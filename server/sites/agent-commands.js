// The website team's own commands (npm install/ci, npm run build/lint/test, npx vite build, git
// status/diff/log), run by Jarvis in its own macOS sandbox (sandbox.js, through exec.js), never by the
// Agent SDK. The SDK's sandbox let programs reach other apps through LaunchServices (`open`, found by
// tester round 25) and can't be changed, so it is off for website jobs, and every Bash call goes like this:
//   1. the PreToolUse hook checks the command against the allow-list (policy.js checkCommand);
//   2. Jarvis runs it here: without a shell, in the work copy, under sandbox-exec (writes only in the work
//      copy, the job's npm cache and temp folder; no home folder, no .env, no keys, no other apps, no
//      network but Jarvis's npm gate for an install), as its own process group, so Stop or a time limit
//      ends everything it started;
//   3. the hook swaps the agent's command for one that only prints the saved output (`cat '<file>'`), and
//      that exact text is the only Bash command canUseTool lets through. Nothing an agent writes ever runs
//      in the SDK's shell.
// A command that can't run this way (no sandbox, say) fails with a short message; it never runs unsandboxed.

import fs from 'node:fs';
import path from 'node:path';

export const COMMAND_OUTPUT_CHARS = 30_000;          // what the agent sees: the end of the output (errors are there)
const INSTALL_MINUTES = 10;
const OTHER_MINUTES = 5;
const MAX_BUFFER = 20 * 1024 * 1024;

const shellQuote = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;

/** The program and arguments for one allowed command line (already checked by policy.js), or null. */
export function commandPlan(command) {
  const [prog, sub, ...rest] = String(command).trim().split(/ +/);
  if (prog === 'npm' && (sub === 'install' || sub === 'ci')) {
    // Packages' own install scripts never run (also set in the environment by sandbox.js).
    return { cmd: 'npm', args: [sub, ...rest.filter((f) => f !== '--ignore-scripts'), '--ignore-scripts'], net: 'npm', minutes: INSTALL_MINUTES };
  }
  if (prog === 'npm' && (sub === 'run' || sub === 'test')) return { cmd: 'npm', args: [sub, ...rest], net: 'none', minutes: OTHER_MINUTES };
  if (prog === 'npx' && sub === 'vite') return { cmd: 'npx', args: ['--no', 'vite', ...rest], net: 'none', minutes: OTHER_MINUTES };
  if (prog === 'git') return { cmd: 'git', args: [sub, ...rest], net: 'none', minutes: OTHER_MINUTES, git: true };
  return null;
}

/** The end of a long output, marked as cut. */
export function tailOf(text, max = COMMAND_OUTPUT_CHARS) {
  const s = String(text);
  return s.length <= max ? s : `(earlier output cut)\n${s.slice(-max)}`;
}

/**
 * @param run       exec.js's fenced runner, made for this job's folder only (createRunner({ roots: [jobDir] }))
 * @param root      the work copy (the agents' cwd)
 * @param jobDir    the job's folder (npm cache, temp folder, the saved outputs)
 * @param gitDir    the site's own .git (git reads it with the job's own index; never writes it)
 * @param signal    the job's Stop
 */
export function createAgentCommands({ run, root, jobDir, gitDir = null, indexFile = null, signal = null, logs = null }) {
  const outDir = path.join(jobDir, 'command-output');
  const npmCache = path.join(jobDir, 'npm-cache');
  const tmp = path.join(jobDir, 'tmp');
  const issued = new Set();
  let n = 0;

  /** Runs one allowed command. Resolves { output, code }. Never throws. */
  async function runOne(command) {
    const plan = commandPlan(command);
    let output;
    let code;
    if (!plan) { output = 'Refused: that command can\'t be run in Jarvis\'s sandbox.'; code = 1; }
    else if (plan.git && !gitDir) { output = 'git isn\'t available in this job.'; code = 1; }
    else {
      const opts = {
        cwd: root, net: plan.net, signal, timeoutMs: plan.minutes * 60_000, maxBuffer: MAX_BUFFER,
        write: [npmCache, tmp], env: { npm_config_cache: npmCache, TMPDIR: tmp },
        ...(plan.git ? { gitDir, workTree: root, indexFile, read: [gitDir, ...(indexFile ? [indexFile] : [])] } : {}),
      };
      let r;
      try { r = await run(plan.cmd, plan.args, opts); } catch (err) { r = { code: 1, stdout: '', stderr: '', error: err?.code || 'error' }; }
      code = Number.isInteger(r.code) ? r.code : 1;
      output = `${r.stdout || ''}${r.stderr ? `\n${r.stderr}` : ''}`.trim();
      if (r.error === 'GIT_MISSING') output = 'git isn\'t installed on this PC.';
      if (r.error === 'SANDBOX') output = 'Refused: Jarvis\'s sandbox isn\'t available, so no command can run.';
      else if (r.killed) output = `${output}\n(stopped: ${signal?.aborted ? 'the job was stopped' : `it ran past ${plan.minutes} minutes`})`.trim();
      // Ids and outcomes only: never the output.
      logs?.event?.({ type: 'site-agent-command', cmd: plan.cmd, sub: plan.args[plan.cmd === 'npx' ? 1 : 0], code, killed: !!r.killed });
    }
    return { output, code };
  }

  /** Runs one allowed command; resolves the Bash command that shows its result. Never throws. */
  async function execute(command) {
    const { output, code } = await runOne(command);
    fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
    const file = path.join(outDir, `${++n}.txt`);
    fs.writeFileSync(file, tailOf(output));
    const show = `cat ${shellQuote(file)}${code === 0 ? '' : `; exit ${Math.min(Math.max(code, 1), 255)}`}`;
    issued.add(show);
    return { show, code };
  }

  return {
    execute,
    /** The same without a shell command to show it: { output, code } (Windows, command-tool.js). */
    async run(command) { const r = await runOne(command); return { ...r, output: tailOf(r.output) }; },
    /** Is this exactly a command Jarvis made to show a result? (The only Bash the SDK may run.) */
    isIssued: (command) => issued.has(String(command)),
  };
}
