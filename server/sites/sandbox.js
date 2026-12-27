// The macOS sandbox for every program Jarvis itself runs in a website job: git, npm (install and build)
// and the preview server. Anything the team touched is untrusted, and a build runs the site's code
// (configs, plugins, any file a CSS or JS line names), so it all runs under Seatbelt (`sandbox-exec`,
// built into macOS) with a profile made here:
//   - writes: only the job's own folder (or the site's own copy for git), plus /dev/null and the like;
//   - reads: nothing in the home folder, the temp folders or external drives, except the job's folder,
//     Node's own install and what a call names; never a `.env` file anywhere;
//   - network: none, or only Jarvis's npm gate (proxy.js, registry.npmjs.org) for an install, or only
//     127.0.0.1 for the preview server (listening only: it can't connect out, not even to Jarvis's own port);
//   - other apps: macOS's LaunchServices, Apple Events and the clipboard can't be reached, so `open`,
//     `lsappinfo`, `osascript` and `pbcopy` can't start, see or control anything outside, and no signal
//     reaches a program outside the sandbox (tester round 25); no app's preferences (`defaults`), no
//     Keychain, no Spotlight (tester round 26).
// If the sandbox can't start, nothing runs (callers refuse the job). There is no unsandboxed fallback.
// Windows has a locked-down space of its own: win-sandbox.js.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isWindows } from '../windows.js';
import { windowsSandboxOn } from './win-sandbox.js';

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** The real path of a folder or file, or of its nearest existing parent plus the rest. */
export function realish(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(cur), ...rest); } catch { /* not there yet */ }
    const up = path.dirname(cur);
    if (up === cur) return path.resolve(p);
    rest.unshift(path.basename(cur));
    cur = up;
  }
}

/** Node's own install (the folder holding bin/node and lib/node_modules/npm). */
export const NODE_PREFIX = realish(path.dirname(path.dirname(process.execPath)));
export const NODE_BIN = path.join(NODE_PREFIX, 'bin');

/** The real git program (not the /usr/bin/git shim, which looks in the home folder for Xcode settings). */
export const GIT_PATH = (() => {
  try {
    const r = spawnSync('/usr/bin/xcrun', ['--find', 'git'], { encoding: 'utf8', timeout: 10_000 });
    const p = r.status === 0 ? r.stdout.trim() : '';
    if (p && fs.existsSync(p)) return realish(p);
  } catch { /* no Xcode tools */ }
  return '/usr/bin/git';
})();

// Folders no sandboxed program may read: the home folder (Desktop, Documents, Downloads, keys,
// Jarvis's own folder and its .env), every temp folder, other users and external drives.
function privateRoots(home) {
  const tmp = [os.tmpdir(), '/tmp', '/private/tmp', '/private/var/folders', '/var/folders'].map(realish);
  return [...new Set([realish(home), '/Users', '/Volumes', ...tmp])];
}

const sbString = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const subpaths = (list) => list.map((p) => `(subpath ${sbString(p)})`).join(' ');

/** Every parent folder of `p` (for looking up names on the way, never for listing or reading them). */
function parents(p) {
  const out = [];
  let cur = path.dirname(p);
  for (;;) { out.push(cur); const up = path.dirname(cur); if (up === cur) break; cur = up; }
  return out;
}

/**
 * The package.json files in the folders above `dir` (Jarvis's own, the workspace's...). Build tools look
 * for settings upwards (browserslist via autoprefixer, for example) and stop with EPERM when the sandbox
 * hides a file that is there, so these files, and only these, may be read: they hold package names, never
 * secrets. Jarvis's data folder sits inside its project folder, so a site build always passes them.
 */
export function parentPackageFiles(dir) {
  const out = [];
  for (const d of parents(realish(dir))) {
    const f = path.join(d, 'package.json');
    try { if (fs.lstatSync(f).isFile()) out.push(f); } catch { /* none there */ }
  }
  return out;
}

// The macOS services that would let a sandboxed program reach other apps. Denying launchservicesd makes
// `open` fail ("Unable to find application") and `lsappinfo` see nothing; checked by tests/sites-sandbox.test.js.
export const OTHER_APPS = '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd") (global-name-prefix "com.apple.lsd.")'
  + ' (global-name "com.apple.coreservices.quarantine-resolver") (global-name "com.apple.coreservices.appleevents")'
  + ' (global-name-prefix "com.apple.pasteboard.") (global-name "com.apple.windowserver.active"))\n(deny appleevent-send)\n'
  // Other apps' settings (`defaults` asks cfprefsd, which reads and writes outside the sandbox; tester round 26,
  // BUG-88), the Keychain (securityd) and Spotlight's index (file names anywhere). Node, npm, git and vite
  // don't use any of them (npm's TLS is Node's own; an install through the gate was rechecked in test mode).
  + '(deny user-preference-read user-preference-write)\n'
  + '(deny mach-lookup (global-name-prefix "com.apple.cfprefsd.") (global-name "com.apple.securityd") (global-name-prefix "com.apple.securityd.")'
  + ' (global-name "com.apple.SecurityServer") (global-name-prefix "com.apple.security.") (global-name "com.apple.trustd") (global-name "com.apple.trustd.agent")'
  + ' (global-name-prefix "com.apple.metadata.") (global-name "com.apple.mdworker.shared"))';

/**
 * The Seatbelt profile.
 * @param write  folders it may write (and read)
 * @param read   more folders it may read
 * @param net    'none' | 'gate' (only Jarvis's npm gate on 127.0.0.1:gatePort) | 'local' (127.0.0.1 only)
 */
export function buildProfile({ write = [], read = [], net = 'none', gatePort = null, home = os.homedir() } = {}) {
  const w = [...new Set(write.map(realish))];
  const r = [...new Set([...read.map(realish), NODE_PREFIX, path.dirname(GIT_PATH)])];
  const lines = ['(version 1)', '(allow default)', '(deny network*)'];
  if (net === 'gate' && Number.isInteger(gatePort)) lines.push(`(allow network-outbound (remote ip "localhost:${gatePort}"))`);
  if (net === 'local') {
    lines.push('(allow network-bind (local ip "localhost:*"))', '(allow network-inbound (local ip "localhost:*"))');
  }
  // No other apps: LaunchServices (open, lsappinfo), Apple Events (osascript) and the clipboard.
  lines.push(OTHER_APPS);
  // Signals only to programs in this same sandbox (npm stopping its own scripts), never to Jarvis, Chrome or others.
  lines.push('(deny signal)', '(allow signal (target same-sandbox))');
  lines.push('(deny file-write*)');
  lines.push(`(allow file-write* ${subpaths(w)} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/fd/"))`);
  lines.push(`(deny file-read* ${subpaths(privateRoots(home))})`);
  lines.push(`(allow file-read* ${subpaths([...w, ...r])})`);
  const names = [...new Set([...w, ...r].flatMap(parents))];
  if (names.length) lines.push(`(allow file-read-metadata ${names.map((p) => `(literal ${sbString(p)})`).join(' ')})`);
  // Last, so it wins over every allow above: no .env file, anywhere, in any letter case.
  lines.push('(deny file-read* file-write* (regex #"/\\.[Ee][Nn][Vv]([^/]*)$"))');
  return lines.join('\n');
}

/** The environment for sandboxed programs: a short PATH, a home and temp folder of the job's own, no keys. */
export function sandboxEnv({ home = '/var/empty', tmp = '/var/empty', extra = {} } = {}) {
  const env = {
    PATH: `${NODE_BIN}:/usr/bin:/bin:/usr/sbin:/sbin`, HOME: home, TMPDIR: tmp, LANG: 'en_US.UTF-8',
    USER: process.env.USER || 'jarvis', LOGNAME: process.env.USER || 'jarvis',
    npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0',
  };
  for (const [k, v] of Object.entries(extra)) if (!isKeyName(k) && v != null) env[k] = String(v);
  return env;
}

/** Names that hold keys or tokens never reach a sandboxed program. */
export function isKeyName(name) {
  return /KEY|TOKEN|SECRET|PASSWORD|ANTHROPIC|CREDENTIAL|AUTH/i.test(String(name));
}

let available = null;
/** True if macOS lets Jarvis start a sandbox here (checked once). On Windows: win-sandbox.js. */
export function sandboxAvailable() {
  if (isWindows()) return windowsSandboxOn();
  if (available === null) {
    try {
      available = process.platform === 'darwin' && fs.existsSync(SANDBOX_EXEC)
        && spawnSync(SANDBOX_EXEC, ['-p', buildProfile({}), '/usr/bin/true'], { timeout: 10_000 }).status === 0;
    } catch { available = false; }
  }
  return available;
}

/** The command line that runs `cmd args` inside the sandbox. */
export function sandboxed(cmd, args, profileOpts) {
  return [SANDBOX_EXEC, ['-p', buildProfile(profileOpts), cmd, ...args]];
}
