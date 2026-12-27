// Opening things on a Windows PC for the owner: the Windows side of mac-open.js, with the same rules.
//   - web pages: only http and https addresses
//   - files: documents, pictures, audio and video only (SAFE_FILE_TYPES), never programs, scripts, installers
//     or shortcuts, wherever they are
//   - files and folders: only inside the owner's user folder, never AppData, hidden folders or the Recycle Bin
//   - apps: only apps in the Start menu, matched by name
// Nothing goes through a command shell (see windows.js). Files are found by looking through the owner's user
// folder itself: Windows' own search index is often off or incomplete.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { SAFE_FILE_TYPES, safeUrl } from './mac-open.js';
import { oddWindowsPath, runPowerShell, systemProgram, urlCommand } from './windows.js';

const W = path.win32;
const SKIP = new Set(['appdata', 'application data', 'local settings', 'node_modules', '$recycle.bin', 'start menu', 'sendto', 'recent',
  'templates', 'nethood', 'printhood', 'cookies']);
const skipped = (name) => name.startsWith('.') || SKIP.has(name.toLowerCase());
const FIND_MS = 8000;

const OPEN_FILE = "$ErrorActionPreference = 'Stop'; Invoke-Item -LiteralPath $env:JARVIS_OPEN";
const OPEN_APP = "$ErrorActionPreference = 'Stop'; Start-Process -FilePath ('shell:AppsFolder\\' + $env:JARVIS_OPEN)";
const LIST_APPS = "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress";

/** True for a file or folder Jarvis may open: in the owner's user folder, not hidden or AppData, and a safe kind. */
export function safeWindowsPath(p, { home = os.homedir(), isDir = null } = {}) {
  const s = String(p || '');
  if (!W.isAbsolute(s) || oddWindowsPath(s)) return false;
  const full = W.resolve(s);
  const rel = W.relative(home, full);       // ignores letter case, as Windows does
  if (W.isAbsolute(rel)) return false;
  const parts = rel.split('\\').filter(Boolean);
  if (parts[0] === '..' || parts.some(skipped)) return false;
  let dir = isDir;
  if (dir === null) { try { dir = fs.statSync(full).isDirectory(); } catch { return false; } }
  return dir || SAFE_FILE_TYPES.has(W.extname(full).slice(1).toLowerCase());
}

/**
 * Files or folders in the owner's user folder whose names contain all the words. Newest first, at most `limit`.
 * Looks at the nearest folders first and stops after `maxMs`, so a huge disk never keeps the owner waiting.
 * Links to other places are not followed. `p` is the path style (the tests look through a Mac folder).
 */
export async function findOnWindows(name, { kind = 'file', home = os.homedir(), limit = 8, maxMs = FIND_MS, now = Date.now, p = W } = {}) {
  const words = String(name || '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}\s._-]/gu, ' ').split(/\s+/)
    .filter((w) => w.length > 1 && !['my', 'the', 'file', 'folder', 'document', 'doc'].includes(w)).slice(0, 6);
  if (!words.length) return [];
  const until = now() + maxMs;
  const matches = (n) => { const t = n.toLowerCase().normalize('NFC'); return words.every((w) => t.includes(w)); };
  const found = [];
  let level = [home];
  while (level.length && now() < until && found.length < 200) {
    const next = [];
    // A few folders at a time, so Jarvis can keep talking meanwhile.
    for (let i = 0; i < level.length && now() < until && found.length < 200; i += 16) {
      await Promise.all(level.slice(i, i + 16).map(async (dir) => {
        let entries = [];
        try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          if (skipped(e.name)) continue;
          const full = p.join(dir, e.name);
          let isDir = e.isDirectory();
          if (e.isSymbolicLink()) {
            // OneDrive's own folders can look like links but lead to themselves: those are fine.
            try {
              if ((await fs.promises.realpath(full)).toLowerCase() !== full.toLowerCase()) continue;
              isDir = (await fs.promises.stat(full)).isDirectory();
            } catch { continue; }
          } else if (!isDir && !e.isFile()) continue;
          if (isDir) next.push(full);
          if (isDir !== (kind === 'folder') || !matches(e.name)) continue;
          if (!isDir && !SAFE_FILE_TYPES.has(p.extname(e.name).slice(1).toLowerCase())) continue;
          try { found.push({ path: full, modified: (await fs.promises.stat(full)).mtimeMs }); } catch { /* gone since */ }
        }
      }));
    }
    level = next;
  }
  return found.sort((a, b) => b.modified - a.modified).slice(0, limit);
}

/** The Start menu's apps from PowerShell's answer: [{ name, id }] (web links and uninstallers left out). */
export function parseApps(json) {
  let list;
  try { list = JSON.parse(json); } catch { return []; }
  return (Array.isArray(list) ? list : [list])
    .filter((a) => a && typeof a.Name === 'string' && typeof a.AppID === 'string' && a.AppID && !/:\/\//.test(a.AppID) && !/\buninstall/i.test(a.Name))
    .map((a) => ({ name: a.Name.trim(), id: a.AppID }));
}

/** The app the owner means, by name: exact, then without the maker's name, then by how it starts. */
export function matchApp(name, apps) {
  const want = String(name || '').toLowerCase().replace(/^(the|my)\s+/, '').replace(/\s+app$/, '').trim();
  if (!want) return null;
  const low = (a) => a.name.toLowerCase();
  return apps.find((a) => low(a) === want)
    || apps.find((a) => low(a).replace(/^(google|microsoft|windows)\s+/, '') === want)
    || apps.find((a) => low(a).startsWith(want))
    || null;
}

/** Really open something. `what` is one of { url }, { file }, { reveal }, { app }. Resolves true if it started. */
function openForReal(what) {
  if (what.file) return runPowerShell(OPEN_FILE, { JARVIS_OPEN: what.file }).then((r) => r.ok);
  if (what.app) return runPowerShell(OPEN_APP, { JARVIS_OPEN: what.app }).then((r) => r.ok);
  return new Promise((resolve) => {
    if (what.url) { execFile(...urlCommand(what.url), { timeout: 10_000, windowsHide: true }, (err) => resolve(!err)); return; }
    // File Explorer answers 1 even when all went well, so only "couldn't start" counts as a problem. The path has no
    // quote in it (oddWindowsPath), and quotes keep a comma in its name from ending it.
    execFile(systemProgram('explorer.exe'), [`/select,"${what.reveal}"`], { timeout: 10_000, windowsVerbatimArguments: true },
      (err) => resolve(!err || typeof err.code === 'number'));
  });
}

/** The opener for Windows, with the same methods as mac-open.js's createOpener. `run` really opens; tests record. */
export function createWindowsOpener({
  run = openForReal, home = os.homedir(), env = process.env, exists = fs.existsSync, safe = (p) => safeWindowsPath(p, { home }),
  find = (name, kind) => findOnWindows(name, { kind, home }),
  listApps = async () => parseApps((await runPowerShell(LIST_APPS)).stdout),
} = {}) {
  let known = [];                   // the Start menu as last read: only these may be started
  const go = async (what) => ((await run(what)) ? { ok: true } : { ok: false, why: 'failed' });
  return {
    home,
    find,
    computer: 'PC',
    filesApp: 'File Explorer',
    /** "Downloads" -> its folder. OneDrive often holds Desktop, Documents and Pictures instead of the user folder. */
    place(word) {
      const k = String(word).toLowerCase().replace(/^(my|the)\s+/, '').replace(/\s+folder$/, '').trim();
      const places = { desktop: 'Desktop', downloads: 'Downloads', documents: 'Documents', pictures: 'Pictures', movies: 'Videos', videos: 'Videos', music: 'Music' };
      if (k === 'home') return home;
      if (!Object.hasOwn(places, k)) return null;
      const cloud = env.OneDrive && W.join(env.OneDrive, places[k]);
      return cloud && exists(cloud) ? cloud : W.join(home, places[k]);
    },
    async findApp(name) { known = await listApps(); return matchApp(name, known); },
    async website(url) { const u = safeUrl(url); return u ? go({ url: u }) : { ok: false, why: 'bad-url' }; },
    async path(p, { reveal = false } = {}) {
      if (!safe(p)) return { ok: false, why: 'not-allowed' };
      const full = W.resolve(p);
      return go(reveal ? { reveal: full } : { file: full });
    },
    async app(app) { return known.some((a) => a.id === app?.id) ? go({ app: app.id }) : { ok: false, why: 'not-allowed' }; },
  };
}

/** A stand-in for test mode on Windows: records what would have opened, opens nothing. */
export function createFakeWindowsOpener({ record = null, ...rest } = {}) {
  const opened = [];
  const run = async (what) => {
    opened.push(what);
    if (record) try { fs.appendFileSync(record, `${JSON.stringify(what)}\n`); } catch { /* test mode only */ }
    return true;
  };
  return { ...createWindowsOpener({ ...rest, run }), opened };
}
