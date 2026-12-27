// Running git, npm and node for website jobs: without a shell, only inside Jarvis's own site folders
// (business-data/sites, business-data/site-jobs), and always inside the macOS sandbox (sandbox.js). A working folder
// anywhere else is refused before anything starts. What a run may write is its "unit": the one job
// folder (business-data/site-jobs/<id>) or the one site copy (business-data/sites/<name>) it runs in, plus any extra
// folder the caller names (also inside those roots). The environment is short and holds no keys.
// git never looks for its repository by itself: it is always told which one (--git-dir, --work-tree).

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { sandboxed, sandboxEnv, sandboxAvailable, realish, isKeyName, GIT_PATH, parentPackageFiles } from './sandbox.js';
import { startNpmGate, NPM_HOST } from './proxy.js';
import { createReaper, killFamiliesSync } from './reaper.js';
import { isWindows } from '../windows.js';
import { createWindowsRunner } from './win-sandbox.js';

const inside = (root, p) => { const r = path.relative(root, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

/** A minimal environment for programs (the Agent SDK's too): what they need to work, and no keys. */
export function cleanEnv(extra = {}, from = process.env) {
  const keep = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TMPDIR'];
  const out = {};
  for (const k of keep) if (from[k]) out[k] = from[k];
  // npm: never run the packages' own install scripts, and no network chatter beyond the download.
  Object.assign(out, { npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' });
  return { ...out, ...extra };
}

/** Git settings for every git command: no hooks (a hook is code), no fsmonitor, no signing, Jarvis as the author. */
export const GIT_SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'user.name=Jarvis', '-c', 'user.email=jarvis@localhost',
  '-c', 'core.fsmonitor=false', '-c', 'protocol.allow=never', '-c', 'core.sshCommand=false', '-c', 'diff.external=', '-c', 'core.pager=cat'];

/** The folder a run may write: the first folder below the root it runs in (one job, or one site copy). */
export function unitOf(fence, dir) {
  for (const r of fence) {
    if (!inside(r, dir)) continue;
    const rel = path.relative(r, dir);
    return rel === '' ? r : path.join(r, rel.split(path.sep)[0]);
  }
  return null;
}

const refuse = (code, message) => Promise.reject(Object.assign(new Error(message), { code }));

// Commands still running, ended if Jarvis itself exits (they run detached, in groups of their own).
const live = new Set();
process.once('exit', () => {
  for (const r of live) r.killGroup();
  killFamiliesSync([...live].map((r) => r.family));
});

/**
 * @param roots  the only folders commands may run in (and below)
 * @returns run(cmd, args, opts) -> Promise<{ code, stdout, stderr }>; never throws for a failed program
 *          (code != 0); rejects for a folder outside the roots. opts:
 *          cwd, timeoutMs, signal (both end the program's whole process group), maxBuffer (output bytes; more ends it),
 *          env (more variables; key names are dropped),
 *          net 'none' (default) | 'npm' (only registry.npmjs.org, through Jarvis's gate),
 *          write [more folders inside the roots], read [more folders it may read],
 *          git only: gitDir, workTree (default: cwd/.git, which must be a real folder, and cwd), indexFile.
 */
export function createRunner({ roots, spawnImpl = spawn, startGate = startNpmGate, isAvailable = sandboxAvailable } = {}) {
  if (isWindows()) return createWindowsRunner({ roots, isAvailable });
  const fence = roots.map((r) => realish(r));
  return async function run(cmd, args, { cwd, timeoutMs = 120_000, env = {}, signal = null, net = 'none', write = [], read = [], gitDir = null, workTree = null, indexFile = null, maxBuffer = 20 * 1024 * 1024 } = {}) {
    const dir = cwd ? realish(String(cwd)) : '';
    const unit = cwd ? unitOf(fence, dir) : null;
    if (!unit) return refuse('OUTSIDE', 'outside the site folders');
    const writable = [unit, ...write.map((w) => realish(w))];
    if (writable.some((w) => !fence.some((r) => inside(r, w)))) return refuse('OUTSIDE', 'writes outside the site folders');
    if (!isAvailable()) return { code: 126, stdout: '', stderr: '', error: 'SANDBOX' };

    let program = cmd;
    let fullArgs = args;
    const extra = { ...env };
    if (cmd === 'git') {
      // Never let git find a repository by itself (a planted .git file or folder in the copy would
      // otherwise choose its config, and with it commands to run).
      let gd = gitDir;
      let wt = workTree || dir;
      if (!gd && args[0] !== 'init') {
        gd = path.join(dir, '.git');
        let st = null;
        try { st = fs.lstatSync(gd); } catch { /* none */ }
        if (!st || !st.isDirectory()) return { code: 128, stdout: '', stderr: '', error: 'GIT_DIR' };
      }
      program = GIT_PATH;
      fullArgs = [...GIT_SAFE, ...(gd ? ['--git-dir', gd, '--work-tree', wt] : []), ...args];
      if (indexFile) extra.GIT_INDEX_FILE = indexFile;
      extra.GIT_CEILING_DIRECTORIES = path.dirname(unit);
    }
    const home = fs.existsSync(path.join(unit, 'home')) ? path.join(unit, 'home') : '/var/empty';
    const tmp = fs.existsSync(path.join(unit, 'tmp')) ? path.join(unit, 'tmp') : '/var/empty';
    let gate = null;
    if (net === 'npm') {
      gate = await startGate();
      Object.assign(extra, { npm_config_https_proxy: gate.url, npm_config_proxy: gate.url, npm_config_registry: `https://${NPM_HOST}/` });
    }
    for (const k of Object.keys(extra)) if (isKeyName(k)) delete extra[k];
    const [sbx, sbxArgs] = sandboxed(program, fullArgs, { write: writable, read: [...read, ...parentPackageFiles(unit)], net: gate ? 'gate' : 'none', gatePort: gate?.port });
    try {
      if (signal?.aborted) return { code: 1, stdout: '', stderr: '', killed: true, error: 'ABORT_ERR' };
      return await new Promise((resolve) => {
        // Its own process group (detached), so a timeout or Stop ends everything it started at once; and
        // reaper.js for programs that left the group (setsid, detached): family records, and the folder.
        const out = { stdout: [], stderr: [], bytes: 0 };
        let killed = false;
        let tooBig = false;
        let child = null;
        let closed = false;
        let ending = false;
        let reaper = null;
        const killGroup = () => { if (child?.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } } };
        const stop = () => { killed = true; killGroup(); };
        const timer = setTimeout(stop, timeoutMs);
        signal?.addEventListener('abort', stop, { once: true });
        const end = async (code, error) => {
          if (ending) return;
          ending = true;
          clearTimeout(timer);
          signal?.removeEventListener?.('abort', stop);
          killGroup();
          await reaper?.finish().catch(() => {});
          live.delete(run);
          // A program that escaped could still hold the output pipe (BUG-90): it has been killed now, but
          // don't wait on the pipe for more than a moment.
          if (child && !closed) {
            await new Promise((r) => {
              const t = setTimeout(() => { child.stdout?.destroy(); child.stderr?.destroy(); r(); }, 300);
              child.once('close', () => { clearTimeout(t); r(); });
            });
          }
          const stdout = Buffer.concat(out.stdout).toString();
          const stderr = Buffer.concat(out.stderr).toString();
          if (killed) resolve({ code: 1, stdout, stderr, killed: true, error: signal?.aborted ? 'ABORT_ERR' : 'ETIMEDOUT' });
          else if (tooBig) resolve({ code: 1, stdout, stderr, error: 'MAXBUFFER' });
          else if (error) resolve({ code: 1, stdout, stderr, error });
          else resolve({ code, stdout, stderr });
        };
        const run = { killGroup, family: new Map() };
        try {
          child = spawnImpl(sbx, sbxArgs, { cwd: dir, env: sandboxEnv({ home, tmp, extra }), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
        } catch (err) { void end(1, err?.code || 'error'); return; }
        if (!child?.pid) { void end(1, 'SPAWN'); return; }
        live.add(run);
        // git runs no site code (no hooks, no filters), and it works in the site's own folder too: only
        // commands that can run site code get the folder sweep.
        reaper = createReaper(child.pid, unit, { sweepFolder: cmd !== 'git' });
        run.family = reaper.family;
        reaper.watch();
        for (const [name, stream] of [['stdout', child.stdout], ['stderr', child.stderr]]) {
          stream?.on('data', (b) => {
            out.bytes += b.length;
            if (out.bytes > maxBuffer) { if (!tooBig) { tooBig = true; killGroup(); } return; }
            out[name].push(b);
          });
        }
        child.once('close', () => { closed = true; });
        child.once('error', (err) => void end(1, err?.code || 'error'));
        child.once('exit', (code) => void end(typeof code === 'number' ? code : 1));
      });
    } finally {
      await gate?.close();
    }
  };
}
