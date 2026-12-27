// What Jarvis needs to know about Windows (docs/WINDOWS-TRIAL.md). The Mac never uses anything here except
// isWindows(), which is false there. Every function takes what it reads from the computer as an argument,
// so the tests can play a Windows PC on a Mac.
//
// Rules, as on the Mac: programs are started directly, never through a shell (no cmd.exe, no .bat or .cmd
// files), by their full path (Windows would otherwise look in the current folder first), and nothing the
// owner says ever becomes part of a command: PowerShell only runs the fixed scripts below, and what to open
// reaches them in an environment variable.

import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { windowsWording } from '../public/js/windows-words.js';

export { windowsWording };
const W = path.win32;

export const isWindows = (platform = process.platform) => platform === 'win32';

/** A server sentence in this computer's words: unchanged on a Mac. */
export const forThisPlatform = (text, platform = process.platform) => (isWindows(platform) ? windowsWording(text) : text);

/** Added to Jarvis's instructions on Windows. What a part needs there, the tool itself says when it is missing. */
export const WINDOWS_PROMPT = `

This computer: it is a Windows PC, not a Mac. Say "File Explorer", never "Finder". Website jobs, full website checks and send_agent's "commands" tool need a one-time setup on this PC. Use them as usual when asked; if a tool answers that something is missing or switched off, tell the owner exactly what it says to do, and don't try another way.`;

/** Jarvis's instructions for this computer: unchanged on a Mac. */
export function promptFor(text, platform = process.platform) {
  return isWindows(platform) ? windowsWording(text) + WINDOWS_PROMPT : text;
}

/** A tool's definition for this computer: unchanged on a Mac, "PC" and "File Explorer" on Windows. */
export function definitionFor(def, platform = process.platform) {
  return isWindows(platform) ? { ...def, description: windowsWording(def.description) } : def;
}

// ---------------------------------------------------------------- programs

/** A Windows program by its full path, e.g. systemProgram('System32', 'notepad.exe'). */
export function systemProgram(...parts) {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return W.join(root, ...parts);
}
export const POWERSHELL = ['System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'];

/** The environment for programs Jarvis opens: this one's, without anything that could be a key. */
function envWithoutKeys(from = process.env) {
  return Object.fromEntries(Object.entries(from).filter(([k]) => !/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(k)));
}

/** Runs one of Jarvis's own fixed scripts. `vars` are its inputs, as environment variables. { ok, stdout } */
export function runPowerShell(script, vars = {}, { run = execFile, timeoutMs = 15_000 } = {}) {
  return new Promise((resolve) => {
    run(systemProgram(...POWERSHELL), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: { ...envWithoutKeys(), ...vars } },
      (err, stdout = '') => resolve({ ok: !err, stdout: String(stdout).replace(/^\uFEFF/, '') }));
  });
}

// A notice in the corner of the screen. The small icon it belongs to goes away again after a few seconds.
const NOTIFY_SCRIPT = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$n = New-Object System.Windows.Forms.NotifyIcon
$n.Icon = [System.Drawing.SystemIcons]::Information
$n.Visible = $true
$n.ShowBalloonTip(8000, 'Jarvis', $env:JARVIS_NOTICE, [System.Windows.Forms.ToolTipIcon]::Info)
Start-Sleep -Seconds 9
$n.Dispose()
`;
/** A Windows notification from Jarvis. Never throws; nothing depends on it. */
export function windowsNotify(text, { powerShell = runPowerShell } = {}) {
  const notice = String(text ?? '').slice(0, 200);
  if (notice) powerShell(NOTIFY_SCRIPT, { JARVIS_NOTICE: notice }, { timeoutMs: 20_000 });
}

/** Where Google Chrome is installed on Windows: for everyone, or only for this account. */
export function windowsChromePlaces(env = process.env) {
  const roots = [env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', env.LOCALAPPDATA];
  return roots.filter(Boolean).map((r) => W.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'));
}

/** Start a program and leave it running on its own. Calls onError if it can't be started. */
function startAlone(file, args, { start = spawn, onError = () => {} } = {}) {
  try {
    const child = start(file, args, { detached: true, stdio: 'ignore', env: envWithoutKeys() });
    child.on('error', onError);
    child.unref();
  } catch { onError(); }
}

/** A web address in the owner's usual browser, by Windows' own handler (it takes no other options). */
export const urlCommand = (url) => [systemProgram('System32', 'rundll32.exe'), ['url.dll,FileProtocolHandler', url]];

/** Opens Jarvis's window: in Chrome (the voice features need it), else the usual browser. */
export function openJarvisWindow(url, { chrome = windowsChromePlaces().find((p) => fs.existsSync(p)), start = spawn } = {}) {
  const usual = () => startAlone(...urlCommand(url), { start });
  if (chrome) startAlone(chrome, [url], { start, onError: usual }); else usual();
}

/** Opens a text file in Notepad (the setup helper's "open my settings file"). */
export function openInNotepad(file, { start = spawn } = {}) {
  startAlone(systemProgram('System32', 'notepad.exe'), [file], { start });
}

// ---------------------------------------------------------------- the Google tool

export const WINDOWS_COMMAND_LIMIT = 32_000;
const GWS_IN_NPM = ['node_modules', '@googleworkspace', 'cli', 'bin', 'gws.exe'];

/**
 * gws.exe by its full path: GWS_PATH from settings, else the user folder's .local\\bin, else where
 * "npm install -g @googleworkspace/cli" puts it, else a folder on the PATH. npm's own "gws" and "gws.cmd" are command
 * scripts, which need a shell, so the program behind them is used instead. When it is nowhere, a path that isn't
 * there is returned, which Jarvis reports as "Google: not set up yet"; a bare "gws" never is.
 */
export function resolveWindowsGws(configured, { home, exists = fs.existsSync, env = process.env } = {}) {
  const usual = W.join(home, '.local', 'bin', 'gws.exe');
  const program = (p) => {
    if (/\.(exe|js)$/i.test(p)) return p;
    const behind = W.join(W.dirname(p), ...GWS_IN_NPM);
    const bare = p.replace(/\.(cmd|bat|ps1)$/i, '');
    return [behind, `${bare}.exe`].find((x) => exists(x)) || `${bare}.exe`;
  };
  if (configured) {
    const p = /^~[\\/]/.test(configured) ? W.join(home, configured.slice(2)) : configured;
    return W.isAbsolute(p) ? program(p) : usual;
  }
  const folders = String(env.PATH || env.Path || '').split(';').map((d) => d.trim().replace(/^"|"$/g, '')).filter((d) => W.isAbsolute(d));
  const npm = env.APPDATA ? [W.join(env.APPDATA, 'npm')] : [];
  return [usual, ...[...npm, ...folders].flatMap((d) => [W.join(d, 'gws.exe'), W.join(d, ...GWS_IN_NPM)])].find((p) => exists(p)) || usual;
}

// ---------------------------------------------------------------- file names

const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;

/**
 * Windows reads some paths as something other than they look, which would let a name slip past a check:
 * "\\server\share" and "\\?\" (another computer, or no checks at all), "file.txt:hidden" and ".env::$DATA" (hidden
 * streams), ".env." and ".env " (the end is dropped), "ENV~1" (a short name), "C:file" (another folder) and NUL or COM1
 * (devices). True for any of those. `root`: a folder Jarvis made itself, whose own name isn't checked.
 */
export function oddWindowsPath(raw, { root = '' } = {}) {
  const s = String(raw ?? '');
  if (/^[\\/]{2}/.test(s)) return true;
  let rest = s;
  const fold = (t) => t.replace(/\//g, '\\').toLowerCase();
  if (root && (fold(s) === fold(root) || fold(s).startsWith(`${fold(root)}\\`))) rest = s.slice(root.length);
  else if (/^[a-z]:[\\/]/i.test(s)) rest = s.slice(2);
  // eslint-disable-next-line no-control-regex
  if (/[:*?"<>|\u0000-\u001f]/.test(rest)) return true;
  return rest.split(/[\\/]+/).some((p) => p && p !== '.' && p !== '..' && (/[. ]$/.test(p) || /~\d/.test(p) || DEVICE.test(p)));
}

/** Search patterns on Windows: no drive letters, and no "\" (there it means a folder, so "..\" could climb out). */
export const oddWindowsPattern = (p) => /[\\:]/.test(String(p ?? ''));

// ---------------------------------------------------------------- the Agent SDK's surroundings

/**
 * What a Windows program needs besides cleanEnv's list to start at all, with the owner's own folders (home,
 * AppData, temp) replaced by the job's. Windows adds the real ones by itself when they are left out.
 */
export function windowsJobEnv(runDir, from = process.env) {
  const out = {};
  for (const k of ['SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'PATHEXT', 'OS', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432',
    'ProgramData', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) if (from[k]) out[k] = from[k];
  const home = W.join(runDir, 'home');
  const tmp = W.join(runDir, 'tmp');
  const drive = /^[a-z]:/i.exec(home)?.[0] || '';
  return { ...out, USERPROFILE: home, HOMEDRIVE: drive, HOMEPATH: home.slice(drive.length), APPDATA: home, LOCALAPPDATA: home, TEMP: tmp, TMP: tmp };
}

// ---------------------------------------------------------------- where the Jarvis folder is

/**
 * On a Mac, Jarvis marks its files as readable by the owner only. Windows ignores that: there, a folder inside the
 * owner's own user folder is private to their account, and anywhere else it may not be. OneDrive would copy the
 * keys and Jarvis's memory to the internet. Returns a plain warning for the start window, or ''.
 */
export function folderWarning(dir, { home, env = process.env } = {}) {
  const inside = (root, p) => { const r = W.relative(root, p); return r === '' || (r.split('\\')[0] !== '..' && !W.isAbsolute(r)); };
  const clouds = [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].filter(Boolean);
  if (clouds.some((c) => inside(c, dir))) {
    return 'Please move the Jarvis folder: it is inside OneDrive, which copies your keys and Jarvis’s memory to the internet. Close this window and move the folder to your own user folder (the one with your name).';
  }
  if (!inside(home, dir)) {
    return 'Please move the Jarvis folder: other people who use this PC may be able to read your keys where it is now. Close this window and move the folder to your own user folder (the one with your name).';
  }
  return '';
}

// ---------------------------------------------------------------- saving files

const pause = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/**
 * Put a finished temporary file in place of the real one. On Windows a virus scanner or the search index can hold a
 * file for a moment, which makes that fail, so it is tried again for up to about half a second.
 */
export function replaceFile(tmp, file, { platform = process.platform, rename = fs.renameSync, wait = pause } = {}) {
  for (let n = 1; ; n++) {
    try { rename(tmp, file); return; } catch (err) {
      if (!isWindows(platform) || n >= 6 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      wait(n * 30);
    }
  }
}

/** Options for deleting a folder a program has only just left (Windows keeps it locked a moment longer). */
export const removeOptions = (platform = process.platform) => ({ recursive: true, force: true, ...(isWindows(platform) ? { maxRetries: 3, retryDelay: 100 } : {}) });
