// What a website job's agents may do (docs/website-agents-plan.md, "What it must never do").
// Enforced in code for every tool call, by the Agent SDK's PreToolUse hook (which runs for every call,
// subagents' included, even ones the SDK would approve by itself) and again by canUseTool. The agents'
// prompt says the same things, but the prompt is not the guard: this file is.
//
//   Files:     read and change only inside the job's work copy (symlinks resolved, ".." refused);
//              never secret files (.env*, keys, .npmrc...); files that run as code on the Mac during an
//              install or build (package.json, lock files, *.config.*, node_modules, .git) are read-only.
//   Commands:  a short allow-list (install the site's own packages, build, lint, test, preview, git
//              status/diff/log), written plainly: no shell operators, no other programs, no extra args.
//   Tools:     only the file tools, Bash, TodoWrite and the Agent tool for the job's own team.
//
// Pure apart from looking at the disk to resolve symlinks; tested directly (tests/sites-policy.test.js).

import fs from 'node:fs';
import path from 'node:path';
import { isWindows, oddWindowsPath, oddWindowsPattern } from '../windows.js';

/** The built-in tools a job may use (passed to the SDK as `tools`). Everything else is refused. */
export const JOB_TOOLS = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'Agent', 'TodoWrite'];
/** Removed from the agents' context entirely (`disallowedTools`), as well as refused below. */
export const BANNED_TOOLS = ['WebFetch', 'WebSearch', 'NotebookEdit', 'Agent(fork)', 'Monitor', 'Workflow', 'Skill', 'AskUserQuestion',
  'CronCreate', 'CronDelete', 'CronList', 'RemoteTrigger', 'PushNotification', 'ScheduleWakeup', 'EnterWorktree', 'ExitWorktree', 'mcp__*'];

/**
 * Commands an agent may run, exactly. `npm run <x>` for these script names only. No dev or preview server:
 * agents' commands can't listen on a port (Jarvis's sandbox, agent-commands.js), and Jarvis makes the
 * before/after preview itself.
 */
export const NPM_SCRIPTS = ['build', 'lint', 'test'];
const NPM_INSTALL_FLAGS = new Set(['--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline']);
const GIT_SUBCOMMANDS = new Set(['status', 'diff', 'log']);
const GIT_FLAGS = new Set(['--short', '-s', '--stat', '--name-only', '--name-status', '--oneline', '--cached', '--staged',
  '--porcelain', '--no-color', '-b', '--branch', '--']);
const SAFE_COMMAND = /^[A-Za-z0-9 ._/@:=+-]+$/;   // no ; & | > < ` $ ( ) quotes globs ~ \ or line breaks

/** The list as the agents are told it (their prompt) and as a refusal message names it. */
export const ALLOWED_COMMANDS_TEXT = 'npm install, npm ci, npm run build, npm run lint, npm run test, '
  + 'npx vite build, git status, git diff, git log (no dev or preview server: Jarvis shows the result itself)';

// ---------------------------------------------------------------- file names

// Secret files: never read or changed, wherever they are.
const SECRET_NAMES = [/^\.env/i, /\.(pem|key|p12|pfx|keystore|jks|crt|cer)$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i,
  /^\.(npmrc|netrc|pypirc|yarnrc|yarnrc\.yml)$/i, /^(secrets?|credentials?)(\.|$)/i, /^\.(ssh|aws|gnupg|docker)$/i, /^service-account.*\.json$/i];
// Read-only: files that decide what runs on the Mac when Jarvis installs, builds or previews the site.
const RUNS_AS_CODE = [/^package\.json$/i, /^package-lock\.json$/i, /^npm-shrinkwrap\.json$/i, /^yarn\.lock$/i, /^pnpm-lock\.yaml$/i,
  /^bun\.lockb?$/i, /\.config\.[cm]?[jt]sx?$/i, /^\.[\w-]+rc\.[cm]?[jt]s$/i, /^\.gitmodules$/i, /^\.gitattributes$/i];
const READ_ONLY_DIRS = new Set(['node_modules', '.git', '.husky']);
// The Mac's disk ignores letter case and Unicode composition (APFS): "Node_Modules" and "node_modules"
// are the same folder. Names are compared in one form: composed (NFC) and lower case.
export const fold = (name) => String(name).normalize('NFC').toLowerCase();

/** Is this file name a secret (a key, a password file, .env)? */
export const isSecretName = (name) => SECRET_NAMES.some((re) => re.test(fold(name)));
/**
 * Is this path (relative to the site, "/" separated) one the agents may read but not change?
 * Also used after a job, on the list of changed files, as a second check.
 */
export function isReadOnlyPath(rel) {
  const parts = String(rel).split(/[\\/]+/).filter(Boolean).map(fold);
  if (parts.some((p) => READ_ONLY_DIRS.has(p))) return true;
  return RUNS_AS_CODE.some((re) => re.test(parts.at(-1) || ''));
}

/** Can the agents see or change this path at all? (No secret file anywhere in it.) */
export const hasSecretPart = (rel) => String(rel).split(/[\\/]+/).some((p) => p && isSecretName(p));

// ---------------------------------------------------------------- paths

/** The real path of `p`, or of its nearest existing parent with the rest added (for a file not made yet). */
export function realOrParent(p) {
  let cur = p;
  const rest = [];
  for (;;) {
    // .native gives the name as it is on disk ("Node_Modules" -> "node_modules" when that exists).
    try { return path.join(fs.realpathSync.native(cur), ...rest.reverse()); } catch {
      const up = path.dirname(cur);
      if (up === cur) return null;
      rest.push(path.basename(cur));
      cur = up;
    }
  }
}
export const inside = (root, p) => { const r = path.relative(root, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

/**
 * Check one path an agent wants to use. `root` is the work copy (its real path). Returns
 * { ok: true, rel } or { ok: false, reason } with a short reason Claude is told.
 */
export function checkPath(root, raw, { write = false, platform = process.platform } = {}) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0')) return { ok: false, reason: 'Refused: no usable path.' };
  if (isWindows(platform) && oddWindowsPath(raw, { root })) return { ok: false, reason: 'Refused: use a plain file name inside the site folder.' };
  if (raw.startsWith('~')) return { ok: false, reason: 'Refused: only files inside the site folder can be used.' };
  if (raw.split(/[\\/]+/).includes('..')) return { ok: false, reason: 'Refused: ".." isn\'t allowed in paths. Use paths inside the site folder.' };
  const abs = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(root, raw);
  if (!inside(root, abs)) return { ok: false, reason: 'Refused: only files inside the site folder can be used.' };
  // Symlinks: where the path really leads must still be inside the copy.
  const real = realOrParent(abs);
  if (!real || !inside(root, real)) return { ok: false, reason: 'Refused: that path leads outside the site folder.' };
  const rel = path.relative(root, abs).split(path.sep).join('/');
  if (hasSecretPart(rel) || hasSecretPart(path.relative(root, real))) return { ok: false, reason: 'Refused: secret files (.env, keys, passwords) are never read or changed.' };
  if (write) {
    try {
      if (fs.lstatSync(abs).isSymbolicLink()) return { ok: false, reason: 'Refused: links can\'t be written through.' };
    } catch { /* a new file */ }
    if (isReadOnlyPath(rel) || isReadOnlyPath(path.relative(root, real))) {
      return { ok: false, reason: 'Refused: package.json, lock files, config files (*.config.*), node_modules and .git are read-only in website jobs, because they run as code on the owner\'s Mac. Change colours and styles in CSS (for example src/index.css) and the components instead.' };
    }
  }
  return { ok: true, rel };
}

/**
 * A glob pattern must stay relative and inside the folder, in every alternative: escapes are taken
 * off and braces opened up first, so "{../x,src}/*" and "\\.\\./x" are seen as the ".." they are.
 */
export function checkPattern(p, platform = process.platform) {
  if (p == null || p === '') return { ok: true };
  if (isWindows(platform) && oddWindowsPattern(p)) return { ok: false, reason: 'Refused: search patterns must use "/" and stay inside the folder (no "\\" or drive letters).' };
  const s = String(p);
  const flat = s.replace(/\\(.)/g, '$1');
  // An alternative that starts at the beginning, after "{" or after "," may not start with "/" or "~".
  if (s.includes('\0') || /(^|[{,])\s*[/~]/.test(flat) || flat.split(/[\\/{},]+/).some((part) => part.trim() === '..')) {
    return { ok: false, reason: 'Refused: search patterns must stay inside the site folder (no "/", "~" or "..").' };
  }
  return { ok: true };
}

// ---------------------------------------------------------------- commands

const REFUSE_COMMAND = `Refused: website jobs can only run these commands, written exactly, one at a time: ${ALLOWED_COMMANDS_TEXT}.`;

/** Is this Bash command on the allow-list? { ok } or { ok: false, reason }. */
export function checkCommand(root, command) {
  const cmd = String(command ?? '').trim();
  if (!cmd || cmd.length > 300 || !SAFE_COMMAND.test(cmd)) return { ok: false, reason: `${REFUSE_COMMAND} No shell operators, quotes or other programs.` };
  const t = cmd.split(/ +/);
  const [prog, sub, ...rest] = t;
  if (prog === 'npm') {
    if ((sub === 'install' || sub === 'ci') && rest.every((f) => NPM_INSTALL_FLAGS.has(f))) return { ok: true };
    if (sub === 'run' && rest.length === 1 && NPM_SCRIPTS.includes(rest[0])) return { ok: true };
    if (sub === 'test' && rest.length === 0) return { ok: true };
    return { ok: false, reason: REFUSE_COMMAND };
  }
  if (prog === 'npx') {
    if (sub === 'vite' && rest.length === 1 && rest[0] === 'build') return { ok: true };
    return { ok: false, reason: REFUSE_COMMAND };
  }
  if (prog === 'git' && GIT_SUBCOMMANDS.has(sub) && rest.length <= 6) {
    for (let k = 0; k < rest.length; k++) {
      const a = rest[k];
      if (GIT_FLAGS.has(a) || /^-n?\d{1,3}$/.test(a) || /^--max-count=\d{1,3}$/.test(a)) continue;
      if (a === '-n' && /^\d{1,3}$/.test(rest[k + 1] || '')) { k += 1; continue; }
      if (a.startsWith('-')) return { ok: false, reason: REFUSE_COMMAND };   // --output=..., -c, --exec... never
      const p = checkPath(root, a);
      if (!p.ok) return p;
    }
    return { ok: true };
  }
  return { ok: false, reason: REFUSE_COMMAND };
}

// ---------------------------------------------------------------- one tool call

/**
 * Judge one tool call. `ctx`: { root: the work copy's real path, roles: the team's subagent names }.
 * Returns { ok: true } or { ok: false, reason }.
 */
export function judgeToolCall(toolName, input = {}, ctx) {
  const { root, roles = [] } = ctx;
  const i = input && typeof input === 'object' ? input : {};
  switch (toolName) {
    case 'Read': return checkPath(root, i.file_path);
    case 'Write': case 'Edit': return checkPath(root, i.file_path, { write: true });
    case 'Glob': {
      const p = i.path ? checkPath(root, i.path) : { ok: true };
      return p.ok ? checkPattern(i.pattern) : p;
    }
    case 'Grep': {
      const p = i.path ? checkPath(root, i.path) : { ok: true };
      return p.ok ? checkPattern(i.glob) : p;
    }
    case 'Bash': {
      if (i.run_in_background) return { ok: false, reason: 'Refused: commands can\'t run in the background in website jobs.' };
      if (i.dangerouslyDisableSandbox) return { ok: false, reason: 'Refused: commands always run in the sandbox.' };
      return checkCommand(root, i.command);
    }
    case 'Agent': case 'Task': {
      if (!roles.includes(i.subagent_type)) return { ok: false, reason: `Refused: only this job's team can be asked: ${roles.join(', ')}.` };
      if (i.isolation || i.run_in_background) return { ok: false, reason: 'Refused: team members work in this folder, in the foreground.' };
      // The SDK runs members in the background unless told not to: it must be said, every time.
      if (i.run_in_background !== false) return { ok: false, reason: 'Refused: start team members with run_in_background: false, so they work one at a time while you wait.' };
      // Each member's model is set by Jarvis (cheap by default); the lead can't swap in a dearer one.
      if (i.model != null) return { ok: false, reason: 'Refused: team members\' models are set by Jarvis. Leave out "model".' };
      return { ok: true };
    }
    case 'TodoWrite': return { ok: true };
    default: return { ok: false, reason: `Refused: ${String(toolName).slice(0, 60)} isn't available in website jobs.` };
  }
}
