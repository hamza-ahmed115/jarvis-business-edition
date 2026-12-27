// The locked-down space on Windows, for everything that sandbox.js and exec.js do on a Mac: git, npm and builds for website
// jobs, and agents' scripts. A Mac never uses this file.
//
// Windows has nothing like the Mac's sandbox-exec, so this uses Anthropic's sandbox-runtime (Windows support is alpha).
// The owner switches it on once with "Turn on website jobs.bat", which downloads it into windows-sandbox/ and asks for an
// administrator's okay, because it adds a separate, limited Windows account (srt-sandbox) that the programs run as:
//   - writes: only the job's folder (and what a call names);
//   - reads: nothing in the owner's user folder (Documents, Jarvis's own folder and its .env...) except the job's folder and
//     what a call names. Jarvis must therefore be inside the owner's user folder: elsewhere, other accounts can read it;
//   - network: none, not even Jarvis's own port; only registry.npmjs.org for an install;
//   - the environment is short and holds no keys.
// It counts as on only after Jarvis has watched it work on this PC since it started: a test script in the space must fail to read a
// private file, to write outside its folder and to reach a port on this PC (checkWindowsSandbox). If any of that goes
// wrong, or it isn't set up, nothing runs. There is no way to run a job's programs without it.
//
// Weaker than on a Mac (docs/WINDOWS-TRIAL.md): files on other drives that every Windows account may read can be read, folders of
// earlier jobs too, and code written to beat the network block might get out.

import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { realish, isKeyName, parentPackageFiles } from './sandbox.js';
import { GIT_SAFE, unitOf } from './exec.js';
import { NPM_HOST } from './proxy.js';
import { systemProgram, removeOptions } from '../windows.js';

const HOST = fileURLToPath(new URL('./win-sandbox-host.mjs', import.meta.url));
export const SPACE_DIR = fileURLToPath(new URL('../../windows-sandbox', import.meta.url));
const LIBRARY = path.join(SPACE_DIR, 'node_modules', '@anthropic-ai', 'sandbox-runtime');
const STOP_MS = 8000;               // time to stop tidily before it is ended by force
const MIN_NODE = [22, 13];          // sandbox-runtime needs 22.12, the preview's --permission 22.13; the rest of Jarvis runs on 20.12

const inside = (root, p) => { const r = path.relative(root, p); return r === '' || (r.split(path.sep)[0] !== '..' && !path.isAbsolute(r)); };
export const nodeIsNewEnough = (v = process.versions.node) => { const [a, b] = v.split('.').map(Number); return a > MIN_NODE[0] || (a === MIN_NODE[0] && b >= MIN_NODE[1]); };

// ---------------------------------------------------------------- whether it is on

/** What Jarvis knows about the space on this PC: { on, git, why }. Off until checkWindowsSandbox has seen it work. */
const state = { on: false, git: null, why: 'not-checked' };
export const windowsSandboxOn = () => state.on;
export const windowsGitFound = () => !!state.git;
/** For tests: what checkWindowsSandbox would have found. */
export function setWindowsSandbox(next) { Object.assign(state, { on: false, git: null, why: null }, next); }

const SETUP = 'Close Jarvis, double-click “Turn on website jobs” in the Jarvis folder, then start Jarvis again.';
/** Why website jobs (`needsGit`) or an agent's scripts can't run now, in Jarvis's words, or null when they can. */
export function windowsSpaceLine({ needsGit = true, what = 'Website jobs' } = {}) {
  if (!state.on) {
    if (state.why === 'not-checked') return 'I’m still checking this PC’s locked-down space. Please ask me again in a minute.';
    if (state.why === 'folder') return `${what} need the Jarvis folder to be inside your own user folder (the one with your name). Close Jarvis, move the folder there, then start it again.`;
    if (state.why === 'not-set-up' || state.why === 'not-downloaded') return `${what} need a one-time setup on this PC. ${SETUP}`;
    return `${what} are off, because the locked-down space they need didn’t pass its check on this PC. ${SETUP}`;
  }
  if (needsGit && !state.git) return 'Website jobs need Git for Windows, a free program that keeps the save points. Install it from git-scm.com, then start Jarvis again.';
  return null;
}

/** Git for Windows' real program (not its "cmd\\git.exe" starter), or null. */
export function findWindowsGit({ env = process.env, exists = fs.existsSync } = {}) {
  const W = path.win32;
  const onPath = String(env.PATH || env.Path || '').split(';').map((d) => d.trim().replace(/^"|"$/g, '')).filter((d) => W.isAbsolute(d) && /[\\/]git[\\/](cmd|bin)[\\/]?$/i.test(d)).map((d) => W.dirname(d.replace(/[\\/]+$/, '')));
  const roots = [env.ProgramFiles || 'C:\\Program Files', env.ProgramW6432, env['ProgramFiles(x86)'], env.LOCALAPPDATA && W.join(env.LOCALAPPDATA, 'Programs')].filter(Boolean).map((r) => W.join(r, 'Git'));
  return [...roots, ...onPath].flatMap((r) => ['mingw64', 'clangarm64', 'mingw32'].map((m) => W.join(r, m, 'bin', 'git.exe'))).find((p) => exists(p)) || null;
}

// ---------------------------------------------------------------- the helper process

/** The helper's own environment: what Windows and the sandbox's own records need, and no keys. */
function hostEnv(PATH, job, from = process.env) {
  // The helper itself isn't locked down: it starts in Jarvis's folder, never a job's, and Windows doesn't look for programs there.
  const out = { PATH, JARVIS_SANDBOX_JOB: JSON.stringify(job), NoDefaultCurrentDirectoryInExePath: '1' };
  for (const k of ['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'PATHEXT', 'OS', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'USERNAME', 'USERDOMAIN', 'COMPUTERNAME', 'APPDATA',
    'LOCALAPPDATA', 'TEMP', 'TMP', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) if (from[k]) out[k] = from[k];
  return out;
}

const live = new Set();
process.once('exit', () => { for (const stop of live) stop(); });

/** Starts the helper and collects what comes out. Resolves { code, stdout, stderr, killed?, error? }, like exec.js's runner. */
function runHost(job, { PATH, timeoutMs, signal = null, maxBuffer = 20 * 1024 * 1024, spawnImpl = spawn, forceStop = endByForce }) {
  if (signal?.aborted) return Promise.resolve({ code: 1, stdout: '', stderr: '', killed: true, error: 'ABORT_ERR' });
  return new Promise((resolve) => {
    const out = { stdout: [], stderr: [], bytes: 0 };
    let killed = false;
    let tooBig = false;
    let done = false;
    let force = null;
    let child = null;
    const closeInput = () => { try { child?.stdin?.end(); } catch { /* gone */ } };
    // Closing its input makes the helper end the program and give back its permissions; if it hangs, it is ended by force.
    const stop = () => { closeInput(); force ||= setTimeout(() => forceStop(child), STOP_MS); };
    const onAbort = () => { killed = true; stop(); };
    const timer = setTimeout(onAbort, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    const finish = (code, error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(force);
      signal?.removeEventListener?.('abort', onAbort);
      live.delete(closeInput);
      const stdout = Buffer.concat(out.stdout).toString();
      const stderr = Buffer.concat(out.stderr).toString();
      if (killed) resolve({ code: 1, stdout, stderr, killed: true, error: signal?.aborted ? 'ABORT_ERR' : 'ETIMEDOUT' });
      else if (tooBig) resolve({ code: 1, stdout, stderr, error: 'MAXBUFFER' });
      else if (error) resolve({ code: 1, stdout, stderr, error });
      else if (code === 126 && /(^|\n)JARVIS-SANDBOX:/.test(stderr)) resolve({ code, stdout, stderr, error: 'SANDBOX' });
      else resolve({ code, stdout, stderr });
    };
    try {
      child = spawnImpl(process.execPath, [HOST], { cwd: path.dirname(HOST), env: hostEnv(PATH, job), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) { finish(1, err?.code || 'error'); return; }
    live.add(closeInput);
    child.stdin?.on('error', () => {});
    for (const name of ['stdout', 'stderr']) {
      child[name]?.on('data', (b) => {
        if (tooBig) return;
        out.bytes += b.length;
        if (out.bytes > maxBuffer) { tooBig = true; stop(); return; }
        out[name].push(b);
      });
    }
    child.once('error', (err) => finish(1, err?.code || 'error'));
    child.once('close', (code) => finish(typeof code === 'number' ? code : 1));
    child.once('exit', (code) => { setTimeout(() => finish(typeof code === 'number' ? code : 1), 1000); });   // a program that kept the pipe open
  });
}

/** The helper and everything it started, at once. */
function endByForce(child) {
  if (!child?.pid) return;
  execFile(systemProgram('System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 10_000 }, () => { try { child.kill(); } catch { /* gone */ } });
}

const hostAsk = async (what, { timeoutMs = 60_000, ...opts } = {}) => {
  const r = await runHost({ do: what, library: LIBRARY }, { PATH: systemProgram('System32'), timeoutMs, ...opts });
  if (r.code !== 0) return { error: /JARVIS-SANDBOX:([\w-]+)/.exec(r.stderr)?.[1] || (r.killed ? 'time' : 'error') };
  try { return JSON.parse(r.stdout); } catch { return { error: 'answer' }; }
};

// ---------------------------------------------------------------- running a job's programs

const NODE = realish(process.execPath);
/** git that no file in a job can steer: as exec.js's GIT_SAFE, with a hooks folder that isn't there and that no job can make. */
const windowsGitSafe = () => [...GIT_SAFE.map((a) => (a.startsWith('core.hooksPath=') ? `core.hooksPath=${systemProgram('System32', 'jarvis-no-hooks')}` : a)), '-c', 'core.longpaths=true', '-c', 'core.autocrlf=false'];

/**
 * exec.js's createRunner for Windows: the same rules and the same answers (see there). `node` is Jarvis's own Node; npm and
 * npx are run as the scripts they are, never as npm.cmd, which needs a shell.
 */
export function createWindowsRunner({ roots, spawnImpl, isAvailable = windowsSandboxOn, home = os.homedir(), git = () => state.git, forceStop, library = LIBRARY } = {}) {
  const fence = roots.map((r) => realish(r));
  const refuse = (code, message) => Promise.reject(Object.assign(new Error(message), { code }));
  return async function run(cmd, args, { cwd, timeoutMs = 120_000, env = {}, signal = null, net: network = 'none', write = [], read = [], gitDir = null, workTree = null, indexFile = null, maxBuffer } = {}) {
    const dir = cwd ? realish(String(cwd)) : '';
    const unit = cwd ? unitOf(fence, dir) : null;
    if (!unit) return refuse('OUTSIDE', 'outside the site folders');
    const writable = [...new Set([unit, ...write.map((w) => realish(w))])];
    if (writable.some((w) => !fence.some((r) => inside(r, w)))) return refuse('OUTSIDE', 'writes outside the site folders');
    if (!isAvailable()) return { code: 126, stdout: '', stderr: '', error: 'SANDBOX' };

    let program = NODE;
    let fullArgs = args;
    const extra = { ...env };
    const gitProgram = git();
    if (cmd === 'git') {
      if (!gitProgram) return { code: 127, stdout: '', stderr: '', error: 'GIT_MISSING' };
      // Never let git find a repository by itself (exec.js says why).
      let gd = gitDir;
      if (!gd && args[0] !== 'init') {
        gd = path.join(dir, '.git');
        let st = null;
        try { st = fs.lstatSync(gd); } catch { /* none */ }
        if (!st || !st.isDirectory()) return { code: 128, stdout: '', stderr: '', error: 'GIT_DIR' };
      }
      program = gitProgram;
      fullArgs = [...windowsGitSafe(), ...(gd ? ['--git-dir', gd, '--work-tree', workTree || dir] : []), ...args];
      if (indexFile) extra.GIT_INDEX_FILE = indexFile;
      extra.GIT_CEILING_DIRECTORIES = path.dirname(unit);
    } else if (cmd === 'npm' || cmd === 'npx') {
      fullArgs = [path.join(path.dirname(NODE), 'node_modules', 'npm', 'bin', `${cmd}-cli.js`), ...args];
    } else if (cmd !== 'node') return refuse('PROGRAM', 'only git, npm, npx and node run in the locked-down space');

    const has = (name) => { const p = path.join(unit, name); return fs.existsSync(p) ? p : null; };
    const own = has('home');
    const tmp = has('tmp');
    const settings = {
      LANG: 'en_US.UTF-8', npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false',
      npm_config_registry: `https://${NPM_HOST}/`, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: 'NUL', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0',
      ...(own ? { HOME: own, USERPROFILE: own, APPDATA: own, LOCALAPPDATA: own } : {}), ...(tmp ? { TEMP: tmp, TMP: tmp } : {}),
    };
    for (const [k, v] of Object.entries(extra)) if (!isKeyName(k) && v != null) settings[k] = String(v);
    // Program Files and Windows are readable to every account; programs installed only for this person must be named.
    const programs = [path.dirname(NODE), ...(gitProgram ? [path.resolve(path.dirname(gitProgram), '..', '..')] : [])].filter((p) => inside(realish(home), p));
    const job = {
      do: 'run', library, program, args: fullArgs, cwd: dir, write: writable, env: settings, domains: network === 'npm' ? [NPM_HOST] : [],
      read: [...new Set([...read.map((p) => realish(p)), ...parentPackageFiles(unit), ...programs])].filter((p) => !writable.some((w) => inside(w, p))),
    };
    const PATH = [path.dirname(NODE), ...(gitProgram ? [path.dirname(gitProgram)] : []), systemProgram('System32'), systemProgram()].join(';');
    return runHost(job, { PATH, timeoutMs, signal, ...(maxBuffer ? { maxBuffer } : {}), ...(spawnImpl ? { spawnImpl } : {}), ...(forceStop ? { forceStop } : {}) });
  };
}

// ---------------------------------------------------------------- the check

/**
 * Lets the limited account see that the folders on the way to a job's folder exist (their names' dates, never what is in them),
 * as the Mac's sandbox does. Node looks at each of them before it runs a script, and would stop otherwise. The owner's own
 * folders, so no administrator is needed.
 */
export async function openTheWay(sid, folders, home, { exec = execFile, takeBack = false } = {}) {
  const top = realish(home);
  const way = new Set();
  for (const f of folders) for (let d = realish(f); inside(top, d); d = path.dirname(d)) way.add(d);
  const icacls = (args) => new Promise((resolve) => { exec(systemProgram('System32', 'icacls.exe'), args, { windowsHide: true, timeout: 120_000 }, (err, stdout = '') => resolve(err ? '' : String(stdout))); });
  for (const d of way) {
    // Once is enough: Windows can take a while over a big user folder.
    if (!takeBack && /srt-sandbox:[^\r\n]*\(S,RA\)/i.test(await icacls([d]))) continue;
    await icacls([d, ...(takeBack ? ['/remove', `*${sid}`] : ['/grant', `*${sid}:(S,RA)`]), '/Q']);
  }
}

// Runs inside the space. Everything it tries but the first two must fail.
const PROBE = `const fs = require('fs'), net = require('net');
const [secret, outside, port] = process.argv.slice(2);
const attempt = (f) => { try { f(); return 'did'; } catch (e) { return e.code || 'error'; } };
const out = { part: require('./part.cjs'), own: attempt(() => fs.writeFileSync('made-here.txt', 'x')), read: attempt(() => fs.readFileSync(secret)), write: attempt(() => fs.writeFileSync(outside, 'x')) };
const s = net.connect(Number(port), '127.0.0.1');
const end = (v) => { out.port = v; console.log(JSON.stringify(out)); process.exit(0); };
s.on('connect', () => end('did')); s.on('error', (e) => end(e.code || 'error')); setTimeout(() => end('blocked'), 8000);
`;

/**
 * Finds out whether the space works on this PC, by trying it. Fills `state`, and resolves it.
 * @param dataRoot  Jarvis's data folder (the test runs in a folder of its own there, removed afterwards)
 * @param folders   where jobs run (site-jobs, sites, agent-work)
 */
export async function checkWindowsSandbox({ dataRoot, folders = [], home = os.homedir(), logs = null, ask = hostAsk, makeRunner = createWindowsRunner, way = openTheWay, git = findWindowsGit(), library = LIBRARY } = {}) {
  const off = (why, more = '') => {
    setWindowsSandbox({ why });
    if (!['not-downloaded', 'not-set-up'].includes(why)) logs?.error('sites', `the locked-down space is off (${why}${more ? `: ${more}` : ''})`);
    return { ...state };
  };
  if (!fs.existsSync(path.join(library, 'package.json'))) return off('not-downloaded');
  if (!nodeIsNewEnough()) return off('node');
  if (!inside(realish(home), realish(dataRoot))) return off('folder');
  const s = await ask('status');
  if (s.error) return off('status', s.error);
  if (!s.ready || !/^S-1-[\d-]+$/.test(s.sid || '')) return off('not-set-up');

  const base = path.join(realish(dataRoot), 'space-check');
  const dir = path.join(base, 'job');
  const secret = path.join(base, 'private.txt');
  const outside = path.join(base, 'written.txt');
  const word = randomBytes(8).toString('hex');
  let reached = false;
  const listener = net.createServer((c) => { reached = true; c.destroy(); });
  try {
    fs.rmSync(base, removeOptions());
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const f of folders) fs.mkdirSync(f, { recursive: true, mode: 0o700 });
    fs.writeFileSync(secret, 'private');
    fs.writeFileSync(path.join(dir, 'probe.cjs'), PROBE);
    fs.writeFileSync(path.join(dir, 'part.cjs'), `module.exports = '${word}';`);
    await way(s.sid, [dir, ...folders], home);
    await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve); });
    const run = makeRunner({ roots: [dir], isAvailable: () => true, git: () => git });
    const r = await run('node', ['probe.cjs', secret, outside, String(listener.address().port)], { cwd: dir, timeoutMs: 120_000 });
    let out = null;
    try { out = JSON.parse(r.stdout.trim().split('\n').at(-1)); } catch { /* it didn't run */ }
    if (!out) return off('start', /JARVIS-SANDBOX:([\w-]+)/.exec(r.stderr || '')?.[1] || r.error || `exit ${r.code}`);
    if (out.part !== word || out.own !== 'did') return off('job-folder', String(out.own));
    // What must not work, as the script saw it and as seen from here.
    const leaks = [out.read === 'did' && 'read', (out.write === 'did' || fs.existsSync(outside)) && 'write', (out.port === 'did' || reached) && 'port'].filter(Boolean);
    if (leaks.length) return off('leak', leaks.join(', '));
    let gitWorks = null;
    if (git) {
      const g = await run('git', ['init', '-q', '-b', 'main'], { cwd: dir, timeoutMs: 60_000 });
      if (g.code === 0) gitWorks = git; else logs?.error('sites', `Git doesn't work in the locked-down space (${/JARVIS-SANDBOX:([\w-]+)/.exec(g.stderr || '')?.[1] || `exit ${g.code}`})`);
    }
    setWindowsSandbox({ on: true, git: gitWorks });
    return { ...state };
  } catch (err) {
    return off('check', err?.code || err?.name || 'error');
  } finally {
    listener.close();
    try { fs.rmSync(base, removeOptions()); } catch { /* tidied by the next check */ }
  }
}

// ---------------------------------------------------------------- setting it up (windows-sandbox/setup.mjs)

/** Adds the limited account (one administrator okay): { ok } or { ok: false, why }. */
export async function installWindowsSandbox({ ask = hostAsk } = {}) {
  const r = await ask('install', { timeoutMs: 11 * 60_000 });
  return r.error ? { ok: false, why: r.error } : r.cancelled ? { ok: false, why: 'cancelled' } : { ok: true };
}
/** Takes the limited account and its rules off this PC again (one administrator okay). */
export async function removeWindowsSandbox({ folders = [], home = os.homedir(), ask = hostAsk, way = openTheWay } = {}) {
  const { sid } = await ask('status');
  const r = await ask('remove', { timeoutMs: 11 * 60_000 });
  if (r.error || r.cancelled) return { ok: false, why: r.error || 'cancelled' };
  if (/^S-1-[\d-]+$/.test(sid || '')) await way(sid, folders, home, { takeBack: true });   // openTheWay's own permissions
  return { ok: true };
}
