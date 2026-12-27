// Opening things on this Mac for the owner: web pages, the owner's files and folders, apps, "show in Finder".
// Everything goes through macOS's own `open` command, started directly (no shell), so nothing the owner
// says can become a command. Rules that keep it safe:
//   - web pages: only http and https addresses (no file:, javascript: or app links)
//   - files: documents, pictures, audio and video only. Anything that could run something when
//     opened (apps, scripts, installers, shortcuts, disk images) is refused, wherever it is.
//   - files and folders: only inside the owner's home folder, never Library, hidden folders or the Trash
//   - apps: only apps installed in the Applications folders, matched by name
// Finding files uses Spotlight (`mdfind`), the Mac's own search, limited to the owner's home folder.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const SAFE_FILE_TYPES = new Set(('pdf doc docx xls xlsx csv tsv ppt pptx pages numbers key txt md markdown rtf rtfd odt ods odp '
  + 'png jpg jpeg gif heic webp tiff tif bmp svg mp3 m4a wav aiff aac flac mp4 mov m4v avi mkv epub json xml log ics vcf eml').split(' '));
const SKIP_DIRS = /(^|\/)(Library|\.Trash|node_modules|\.git|\.venv|Applications)(\/|$)|(^|\/)\.[^/]+/;
const APP_DIRS = ['/Applications', '/System/Applications', '/System/Applications/Utilities', '/Applications/Utilities', path.join(os.homedir(), 'Applications')];

/** A web address Jarvis may open, or null. "example.com/page" becomes "https://example.com/page". */
export function safeUrl(text) {
  let t = String(text || '').trim();
  if (!t || /\s/.test(t)) return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(t)) t = `https://${t}`;
  try {
    const u = new URL(t);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (!u.hostname.includes('.') && u.hostname !== 'localhost') return null;
    return u.href;
  } catch { return null; }
}

/** True for a file or folder Jarvis may open: in the owner's home, not hidden or Library, and a safe kind. */
export function safePath(p, { home = os.homedir(), isDir = null } = {}) {
  const full = path.resolve(String(p || ''));
  if (full !== home && !full.startsWith(home + path.sep)) return false;
  const rel = path.relative(home, full);
  if (rel && SKIP_DIRS.test(rel)) return false;
  let dir = isDir;
  if (dir === null) { try { dir = fs.statSync(full).isDirectory(); } catch { return false; } }
  if (dir) return !/\.(app|pkg|mpkg|bundle|workflow|action|prefpane|kext|framework|plugin)$/i.test(full);
  return SAFE_FILE_TYPES.has(path.extname(full).slice(1).toLowerCase());
}

/** Spotlight search for files or folders whose names contain all the words. Newest first, at most `limit`. */
export function findOnMac(name, { kind = 'file', home = os.homedir(), run = execFile, limit = 8 } = {}) {
  const words = String(name || '').toLowerCase().replace(/[^\p{L}\p{N}\s._-]/gu, ' ').split(/\s+/)
    .filter((w) => w.length > 1 && !['my', 'the', 'file', 'folder', 'document', 'doc'].includes(w)).slice(0, 6);
  if (!words.length) return Promise.resolve([]);
  // Each word is matched anywhere in the name, ignoring case and accents. Words are cleaned above,
  // so no quote or backslash can reach the query.
  const query = words.map((w) => `kMDItemFSName == "*${w}*"cd`).join(' && ')
    + (kind === 'folder' ? ' && kMDItemContentType == "public.folder"' : ' && kMDItemContentType != "public.folder"');
  return new Promise((resolve) => {
    run('mdfind', ['-onlyin', home, query], { timeout: 8000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout = '') => {
      if (err && !stdout) { resolve([]); return; }
      const found = [];
      for (const p of String(stdout).split('\n')) {
        if (!p || !safePath(p, { home, isDir: kind === 'folder' })) continue;
        try { const st = fs.statSync(p); found.push({ path: p, modified: st.mtimeMs }); } catch { /* gone since */ }
        if (found.length > 200) break;
      }
      found.sort((a, b) => b.modified - a.modified);
      resolve(found.slice(0, limit));
    });
  });
}

/** Installed apps, by name, e.g. "Notes" -> "/System/Applications/Notes.app". */
export function findApp(name, { dirs = APP_DIRS } = {}) {
  const want = String(name || '').toLowerCase().replace(/\.app$/, '').replace(/^(the|my)\s+/, '').trim();
  if (!want) return null;
  const apps = [];
  for (const d of dirs) {
    try { for (const f of fs.readdirSync(d)) if (f.endsWith('.app')) apps.push(path.join(d, f)); } catch { /* not there */ }
  }
  const base = (p) => path.basename(p, '.app').toLowerCase();
  return apps.find((p) => base(p) === want)
    || apps.find((p) => base(p).replace(/^(google|microsoft|apple)\s+/, '') === want)
    || apps.find((p) => base(p).startsWith(want))
    || null;
}

/**
 * The opener. `run` is macOS's `open` (tests and test mode pass a stand-in that only records).
 * Each method resolves { ok: true } or { ok: false, why }.
 */
export function createOpener({
  run = (args) => new Promise((resolve) => execFile('open', args, { timeout: 10000 }, (err) => resolve(!err))),
  home = os.homedir(),
  find = (name, kind) => findOnMac(name, { kind, home }),
  app = (name) => findApp(name),
} = {}) {
  const go = async (args) => ((await run(args)) ? { ok: true } : { ok: false, why: 'failed' });
  return {
    home,
    find,
    findApp: app,
    async website(url) { const u = safeUrl(url); return u ? go([u]) : { ok: false, why: 'bad-url' }; },
    async path(p, { reveal = false } = {}) {
      if (!safePath(p, { home })) return { ok: false, why: 'not-allowed' };
      return go(reveal ? ['-R', p] : [p]);
    },
    async app(appPath) {
      if (!APP_DIRS.some((d) => path.dirname(appPath) === d) || !appPath.endsWith('.app')) return { ok: false, why: 'not-allowed' };
      return go(['-a', appPath]);
    },
  };
}

/** A stand-in for test mode: records what would have opened, opens nothing. */
export function createFakeOpener({ home = os.homedir(), record = null, find, app } = {}) {
  const opened = [];
  const real = createOpener({ home, find, app, run: async (args) => { opened.push(args); if (record) try { fs.appendFileSync(record, JSON.stringify(args) + '\n'); } catch { /* test mode only */ } return true; } });
  return { ...real, opened };
}
