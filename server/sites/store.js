// The owner's websites (Settings → Websites): a name and a folder. Jarvis never works in the folder the owner
// picks: it takes its OWN COPY into business-data/sites/<name>/, without node_modules, build output, Git history
// or secret files, and starts a Git history there, so every change the owner keeps is a save point that can be
// undone. The folder the owner picked is only read, once, to copy it.
//
// The list is business-data/sites.json (on this Mac only): [{ id, name, folder, source, addedAt }].

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeJsonFile } from '../reminders.js';
import { isSecretName } from './policy.js';
import { isWindows } from '../windows.js';

// Not copied: installed packages, build output, Git history, caches and anything secret.
const SKIP_DIRS = new Set(['node_modules', 'dist', 'dist-ssr', 'build', '.git', '.next', '.nuxt', '.svelte-kit', '.vercel', '.netlify',
  '.cache', '.parcel-cache', '.turbo', 'coverage', '.idea', '.vscode']);
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db']);
export const MAX_COPY_BYTES = 200 * 1024 * 1024;   // a website's own files; more means the wrong folder
export const MAX_COPY_FILES = 20_000;
const DEFAULT_GITIGNORE = 'node_modules\ndist\n.env*\n';

/** "Taylor Plumbing" -> "taylor-plumbing" (folder names in business-data/sites). */
export function slugOf(name) {
  return String(name || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}
const cleanName = (n) => String(n || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

/** Is this file or folder left out of Jarvis's copy? */
export function skipInCopy(name, isDir) {
  if (isDir) return SKIP_DIRS.has(name) || isSecretName(name);
  return SKIP_FILES.has(name) || isSecretName(name);
}

/**
 * Copy `source` into `dest` (which must not exist yet). Reads the source only; links are skipped (a
 * link could lead anywhere). Returns { files, bytes }; throws { code: 'TOO_BIG' } past the limits.
 */
export function copySite(source, dest, { maxBytes = MAX_COPY_BYTES, maxFiles = MAX_COPY_FILES } = {}) {
  // First count, so nothing is written for a folder that is far too big.
  const plan = [];
  let bytes = 0;
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(source, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (!skipInCopy(e.name, true)) walk(r); continue; }
      if (!e.isFile() || skipInCopy(e.name, false)) continue;
      bytes += fs.statSync(path.join(source, r)).size;
      plan.push(r);
      if (plan.length > maxFiles || bytes > maxBytes) throw Object.assign(new Error('folder too big'), { code: 'TOO_BIG' });
    }
  };
  walk('');
  fs.mkdirSync(dest, { recursive: false, mode: 0o700 });
  for (const r of plan) {
    fs.mkdirSync(path.dirname(path.join(dest, r)), { recursive: true, mode: 0o700 });
    fs.copyFileSync(path.join(source, r), path.join(dest, r), fs.constants.COPYFILE_EXCL);
  }
  if (!fs.existsSync(path.join(dest, '.gitignore'))) fs.writeFileSync(path.join(dest, '.gitignore'), DEFAULT_GITIGNORE, { mode: 0o600 });
  return { files: plan.length, bytes };
}

/**
 * @param root     the data folder (business-data/ or business-data/test-mode/); sites go in <root>/sites, the list in <root>/sites.json
 * @param run      the fenced command runner (server/sites/exec.js), for git
 * @param guarded  folders a site may never be copied from (Jarvis's own folder, the home folder itself)
 */
export function createSiteStore({ root, run, logs = null, now = Date.now, guarded = [] } = {}) {
  const sitesDir = path.join(root, 'sites');
  const file = path.join(root, 'sites.json');
  let list = null;

  function load() {
    if (list) return list;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      list = (Array.isArray(raw?.sites) ? raw.sites : []).filter((s) => s && typeof s.name === 'string' && typeof s.folder === 'string'
        && path.dirname(s.folder) === sitesDir);
    } catch (err) {
      if (err.code !== 'ENOENT') logs?.error('sites', `sites.json could not be read (${err.code || 'not JSON'})`);
      list = [];
    }
    return list;
  }
  const save = () => writeJsonFile(root, file, { sites: list }, logs, 'sites');
  const view = (s) => ({ id: s.id, name: s.name, folder: s.folder, source: s.source, addedAt: s.addedAt });

  /** The site the owner means: by name, ignoring case, spaces and "the ... site". */
  function find(name) {
    const want = slugOf(String(name || '').replace(/^the\s+/i, '').replace(/\s+(web)?site$/i, ''));
    if (!want) return null;
    return load().find((s) => s.id === want || slugOf(s.name) === want) || null;
  }

  /** Refuse folders that can't be a website Jarvis should copy. Returns a plain line, or null if fine. */
  function badSource(source) {
    let real;
    try { real = fs.realpathSync(source); } catch { return 'I can’t find that folder.'; }
    if (!fs.statSync(real).isDirectory()) return 'That isn’t a folder.';
    const homeDir = process.env.HOME || (isWindows() ? os.homedir() : null);
    const home = homeDir ? fs.realpathSync(homeDir) : null;
    if (real === path.parse(real).root || real === home) return 'That’s a whole drive or your home folder, not a website folder.';
    for (const g of guarded) {
      let gr;
      try { gr = fs.realpathSync(g); } catch { continue; }
      const r = path.relative(gr, real);
      const r2 = path.relative(real, gr);
      if (r === '' || (!r.startsWith('..') && !path.isAbsolute(r)) || (!r2.startsWith('..') && !path.isAbsolute(r2))) return 'That folder is part of Jarvis itself.';
    }
    if (!fs.existsSync(path.join(real, 'index.html')) && !fs.existsSync(path.join(real, 'package.json'))) {
      return 'That folder doesn’t look like a website: it has no index.html or package.json.';
    }
    return null;
  }

  return {
    list: () => load().map(view),
    /** Forget the list held in working memory (after Privacy's Delete everything removed the folder). */
    reset() { list = null; },
    find,

    /**
     * Add a site: copy `source` into business-data/sites/<slug> and start its Git history. Returns
     * { ok: true, site } or { ok: false, line } (plain words for the Settings page).
     */
    async add(name, source) {
      const n = cleanName(name);
      const id = slugOf(n);
      if (!id) return { ok: false, line: 'Give the site a name.' };
      if (find(n)) return { ok: false, line: 'You already have a site with that name.' };
      const src = String(source || '').trim();
      if (!src || !path.isAbsolute(src)) return { ok: false, line: 'Choose the site’s folder.' };
      const bad = badSource(src);
      if (bad) return { ok: false, line: bad };
      const dest = path.join(sitesDir, id);
      if (fs.existsSync(dest)) return { ok: false, line: 'You already have a site with that name.' };
      fs.mkdirSync(sitesDir, { recursive: true, mode: 0o700 });
      try {
        copySite(fs.realpathSync(src), dest);
      } catch (err) {
        if (fs.existsSync(dest)) fs.rmSync(dest, { recursive: true, force: true });
        logs?.error('sites', `copying a site failed (${err.code || 'error'})`);
        return { ok: false, line: err.code === 'TOO_BIG' ? 'That folder is too big to be one website (over 200 MB or 20,000 files without its packages).' : 'I couldn’t copy that folder.' };
      }
      // Its own Git history: the copy as it came is the first save point.
      const steps = [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-q', '-m', `Jarvis's copy of ${n}`]];
      for (const args of steps) {
        const r = await run('git', args, { cwd: dest, timeoutMs: 60_000 });
        if (r.code !== 0) {
          fs.rmSync(dest, { recursive: true, force: true });
          logs?.error('sites', `git ${args[0]} failed for a new site (exit ${r.code})`);
          return { ok: false, line: 'I couldn’t start the site’s save history (Git), so I didn’t add it.' };
        }
      }
      const site = { id, name: n, folder: dest, source: src, addedAt: now() };
      load().push(site);
      save();
      return { ok: true, site: view(site) };
    },
  };
}
