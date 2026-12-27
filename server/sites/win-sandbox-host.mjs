// Windows only: runs ONE program in the locked-down space, in a small process of its own (started by win-sandbox.js).
// The locked-down space is Anthropic's sandbox-runtime (windows-sandbox/package.json): the program runs as a separate,
// limited Windows account that can read and write only what the job lists, and has no internet except the npm registry
// when the job says so. One process per program, so each has its own lists, as each has its own profile on a Mac.
//
// The job comes as JSON in JARVIS_SANDBOX_JOB: { do: 'run' | 'status' | 'install' | 'remove', library, ... }. The program's output
// goes straight through. Jarvis stops it by closing this process's input, which also happens if Jarvis itself ends.
// If the space can't start, nothing runs: exit code 126 and one line "JARVIS-SANDBOX:<reason>".

import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const refuse = (reason) => { process.stderr.write(`\nJARVIS-SANDBOX:${String(reason).replace(/[^\w-]/g, '').slice(0, 60) || 'error'}\n`); process.exit(126); };
const quietly = (work, ms) => Promise.race([Promise.resolve().then(work).catch(() => {}), new Promise((r) => { setTimeout(r, ms); })]);

const job = JSON.parse(process.env.JARVIS_SANDBOX_JOB || '{}');
delete process.env.JARVIS_SANDBOX_JOB;

let srt = null;
try { srt = await import(pathToFileURL(path.join(job.library, 'dist', 'index.js')).href); } catch { refuse('not-downloaded'); }
const helper = srt.VENDORED_SRT_WIN_EXE;
const srtWin = () => srt.resolveSrtWin({ path: helper });

if (job.do === 'run') await run();
else {
  try {
    let answer;
    if (job.do === 'install') {
      // The owner's own folders (AppData, .npmrc and so on) stay unreadable: skipProfileGrant.
      const r = await srt.installWindowsSandboxAsync({ srtWin: srtWin(), skipProfileGrant: true, timeoutMs: 10 * 60_000 });
      answer = { cancelled: !!r.cancelled };
    } else if (job.do === 'remove') {
      const r = srt.uninstallWindowsSandbox({ srtWin: srtWin(), timeoutMs: 10 * 60_000 });
      answer = { cancelled: !!r.cancelled };
    } else {
      const u = await srt.getWindowsSandboxUserStatusAsync({ srtWin: srtWin() });
      answer = { ready: !!(u.provisioned && u.credPresent), sid: u.sid || null };
    }
    process.stdout.write(JSON.stringify(answer));
    process.exit(0);
  } catch (err) { refuse(err?.code || 'error'); }
}

async function run() {
  const { SandboxManager } = srt;
  let child = null;
  let stopping = false;
  let ended = false;
  const leave = async (code) => {
    if (ended) return;
    ended = true;
    // Ends the tool's session. It keeps its permissions on a job's folder, so later jobs can read that folder, never write it.
    await quietly(() => { SandboxManager.cleanupAfterCommand?.(); return SandboxManager.reset(); }, 10_000);
    process.exit(code);
  };
  const stop = () => { stopping = true; if (child) child.kill(); };
  process.stdin.on('end', stop);
  process.stdin.on('error', stop);
  process.stdin.resume();

  const plain = (list) => (list || []).map((p) => ({ path: p, literal: true }));   // never read as a search pattern
  try {
    await SandboxManager.initialize({
      network: { allowedDomains: job.domains || [], deniedDomains: [] },
      filesystem: { allowRead: plain(job.read), allowWrite: plain(job.write), denyRead: [], denyWrite: [] },
      windows: { srtWin: { path: helper } },
    });
    // The program is started directly, without a shell: `exe` and all its arguments, the last one as the "command".
    const args = job.args;
    const { argv, env } = await SandboxManager.wrapWithSandboxArgv(args.at(-1), { exe: job.program, args: args.slice(0, -1) }, undefined, undefined, job.cwd);
    const cut = argv.indexOf('--');
    // It must be the sandbox's own program, with its strictest account, or nothing is started.
    if (path.resolve(argv[0]) !== path.resolve(helper) || cut < 0 || !argv.slice(0, cut).includes('--write-restricted-token') || argv[cut + 1] !== job.program) {
      throw Object.assign(new Error('unexpected'), { code: 'unexpected-command' });
    }
    const settings = Object.entries(job.env || {}).flatMap(([k, v]) => ['--env', `${k}=${v}`]);
    if (stopping) { await leave(1); return; }
    child = spawn(argv[0], [...argv.slice(1, cut), ...settings, ...argv.slice(cut)], { cwd: job.cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });
    child.once('error', () => { process.stderr.write('\nJARVIS-SANDBOX:start\n'); leave(126); });
    child.once('exit', (code) => leave(typeof code === 'number' ? code : 1));
  } catch (err) {
    process.stderr.write(`\nJARVIS-SANDBOX:${String(err?.code || err?.name || 'error').replace(/[^\w-]/g, '')}\n`);
    await leave(126);
  }
}
