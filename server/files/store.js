// File memory: files the owner adds, kept on this Mac, searched here, read a part at a time.
//
// On disk (business-data/files/, or business-data/test-mode/files/):
//   catalog.json          the list: id, name, kind, size, when added, how many parts
//   <id>/original.<ext>   the owner's copy of the file
//   <id>/parts.json       its text, split into numbered parts (server/files/extract.js)
// Removing a file deletes its folder: copy, text and index together.
//
// Search is keyword search (BM25, the method behind most search engines), run here for free.
// Claude never gets a whole file: a search gives short excerpts with where they are, the contents
// page gives part labels, and a read gives a few parts at most (limits in server/tools/files.js).

import fs from 'node:fs';
import path from 'node:path';
import { extractFile, extOf, KINDS } from './extract.js';
import { replaceFile } from '../windows.js';

export const MAX_FILE_BYTES = 30 * 1024 * 1024;
export const MAX_FILES = 200;
const ID = /^f\d{1,6}$/;

// ---------------------------------------------------------------- words
const STOP = new Set(('a an and are as at be but by for from has have he her his i if in into is it its me my no not of on or our '
  + 'she so than that the their them then there these they this to was we were what when where which who will with you your '
  + 'about can could do does did how should would any all also been being just more most only over such very').split(' '));
/** Simple English word endings, so "invoices" finds "invoice" and "charged" finds "charge". */
function stem(w) {
  if (w.length <= 3 || /\d/.test(w)) return w;
  return w.replace(/(ies)$/, 'y').replace(/(sses)$/, 'ss').replace(/([^s])s$/, '$1').replace(/(ing|ed)$/, (m, e, i) => (i >= 3 ? '' : m));
}
export function terms(text) {
  return (String(text).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/[\p{L}\p{N}]+(?:[.,][\p{N}]+)*/gu) || [])
    .filter((w) => !STOP.has(w) && (w.length > 1 || /\d/.test(w)))
    .map(stem);
}

/** The ~600 characters of a part with the most search words in them, cut at word edges. */
export function excerpt(text, qterms, size = 600) {
  const t = String(text);
  if (t.length <= size) return t;
  const want = new Set(qterms);
  const marks = [];
  for (const m of t.matchAll(/[\p{L}\p{N}]+/gu)) if (want.has(stem(m[0].toLowerCase()))) marks.push(m.index);
  let best = 0; let bestCount = -1;
  for (let i = 0, j = 0; i < marks.length; i++) {
    while (marks[i] - marks[j] > size * 0.8) j++;
    if (i - j > bestCount) { bestCount = i - j; best = marks[j]; }
  }
  let start = Math.max(0, best - 120);
  if (start > 0) start = t.indexOf(' ', start) + 1 || start;
  let end = Math.min(t.length, start + size);
  if (end < t.length) end = t.lastIndexOf(' ', end) > start ? t.lastIndexOf(' ', end) : end;
  return `${start > 0 ? '…' : ''}${t.slice(start, end).trim()}${end < t.length ? '…' : ''}`;
}

/** A file name safe to show and store: no folders, no control characters, not too long. */
export function cleanName(name) {
  const base = String(name || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return base.length > 120 ? base.slice(0, 100) + base.slice(base.lastIndexOf('.')) : base;
}

/**
 * @param root  the data folder (files go in root/files); null keeps everything in working memory (tests).
 */
export function createFileStore({ root = null, now = () => Date.now(), logs = null } = {}) {
  const dir = root ? path.join(root, 'files') : null;
  const catalogFile = dir && path.join(dir, 'catalog.json');
  const memParts = new Map();        // id -> parts, when there's no folder (tests)
  let catalog = null;                 // { next, files: [...] }
  let index = null;                   // built from all parts on first search; dropped on add/remove

  function loadCatalog() {
    if (catalog) return catalog;
    catalog = { next: 1, files: [] };
    if (catalogFile) {
      try {
        const raw = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
        if (raw && Array.isArray(raw.files)) catalog = { next: Number(raw.next) || 1, files: raw.files.filter((f) => ID.test(f.id)) };
      } catch (err) { if (err.code !== 'ENOENT') logs?.error('files', 'the file list could not be read; starting a new one'); }
    }
    return catalog;
  }
  function writeJson(file, obj) {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
    replaceFile(tmp, file);
  }
  function saveCatalog() {
    if (!catalogFile) return;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeJson(catalogFile, catalog);
  }
  const fileDir = (id) => path.join(dir, id);
  function partsOf(id) {
    if (!dir) return memParts.get(id) || null;
    try { return JSON.parse(fs.readFileSync(path.join(fileDir(id), 'parts.json'), 'utf8')); } catch { return null; }
  }
  const find = (id) => loadCatalog().files.find((f) => f.id === String(id)) || null;
  /** Claude may give the file's name instead of its id: accept an exact (case-blind) name too. */
  const resolve = (ref) => find(ref) || loadCatalog().files.find((f) => f.name.toLowerCase() === String(ref).toLowerCase().trim()) || null;

  function buildIndex() {
    const docs = [];
    for (const f of loadCatalog().files) {
      const parts = partsOf(f.id) || [];
      for (const p of parts) {
        const tf = new Map();
        // The file name and the part's heading count too, so "the pricing deck" finds it.
        for (const w of [...terms(p.text), ...terms(`${f.name} ${p.title}`)]) tf.set(w, (tf.get(w) || 0) + 1);
        let len = 0; for (const v of tf.values()) len += v;
        docs.push({ file: f, part: p, tf, len });
      }
    }
    const df = new Map();
    for (const d of docs) for (const w of d.tf.keys()) df.set(w, (df.get(w) || 0) + 1);
    const avg = docs.reduce((s, d) => s + d.len, 0) / (docs.length || 1);
    return { docs, df, avg };
  }

  return {
    kinds: KINDS,

    /** Forget what is held in working memory (after Privacy's Delete everything removed the folder). */
    reset() { catalog = null; index = null; memParts.clear(); },

    /** The list for the Files tab and for Claude. */
    list() {
      return loadCatalog().files.map(({ id, name, kind, size, addedAt, parts, pages, warning }) => ({ id, name, kind, size, addedAt, parts, pages: pages || null, warning: warning || null }));
    },

    /**
     * Add a file. Resolves { file, replaced } or throws an error with `kind`
     * ('too-big', 'too-many', 'unsupported' + advice, 'damaged', 'locked', 'scanned', 'empty', 'save').
     * A file with the same name replaces the old one (a newer version).
     */
    async add(name, bytes) {
      const clean = cleanName(name);
      if (!clean || !extOf(clean)) throw Object.assign(new Error('no name'), { kind: 'unsupported', advice: 'That file has no type at the end of its name (like .pdf), so Jarvis can’t tell what it is.' });
      if (bytes.length > MAX_FILE_BYTES) throw Object.assign(new Error('too big'), { kind: 'too-big' });
      const old = loadCatalog().files.find((f) => f.name.toLowerCase() === clean.toLowerCase());
      if (!old && catalog.files.length >= MAX_FILES) throw Object.assign(new Error('too many'), { kind: 'too-many' });
      const out = await extractFile(clean, bytes);
      const id = `f${catalog.next}`;
      const entry = { id, name: clean, kind: out.kind, size: bytes.length, addedAt: now(), parts: out.parts.length, ...(out.pages ? { pages: out.pages } : {}), ...(out.warning ? { warning: out.warning } : {}) };
      try {
        if (dir) {
          fs.mkdirSync(fileDir(id), { recursive: true, mode: 0o700 });
          fs.writeFileSync(path.join(fileDir(id), `original.${extOf(clean)}`), bytes, { mode: 0o600 });
          writeJson(path.join(fileDir(id), 'parts.json'), out.parts);
        } else memParts.set(id, out.parts);
        catalog.next++;
        catalog.files.push(entry);
        if (old) this.remove(old.id, { save: false });
        saveCatalog();
      } catch (err) {
        if (dir) fs.rmSync(fileDir(id), { recursive: true, force: true });
        logs?.error('files', `could not save an added file (${err.code || 'error'})`);
        throw Object.assign(new Error('save'), { kind: 'save' });
      }
      index = null;
      return { file: this.list().find((f) => f.id === id), replaced: !!old };
    },

    /** Remove a file: its copy, text and index go. Returns the removed entry or null. */
    remove(id, { save = true } = {}) {
      const f = find(id);
      if (!f) return null;
      catalog.files = catalog.files.filter((x) => x.id !== f.id);
      if (dir) fs.rmSync(fileDir(f.id), { recursive: true, force: true });
      memParts.delete(f.id);
      if (save) saveCatalog();
      index = null;
      return f;
    },

    /**
     * Keyword search across every file. `queries`: one or more wordings (Claude sends a few).
     * Returns the best parts, best first: [{ file, part: {n,label,title}, excerpt, score }].
     */
    search(queries, { limit = 5 } = {}) {
      const qs = [].concat(queries).map((q) => String(q || '').slice(0, 300)).filter((q) => q.trim()).slice(0, 6);
      const qterms = [...new Set(qs.flatMap(terms))].slice(0, 40);
      if (!qterms.length) return [];
      index ||= buildIndex();
      const { docs, df, avg } = index;
      const N = docs.length;
      const k1 = 1.2; const b = 0.75;
      const scored = [];
      for (const d of docs) {
        let s = 0;
        for (const w of qterms) {
          const f = d.tf.get(w);
          if (!f) continue;
          const idf = Math.log(1 + (N - df.get(w) + 0.5) / (df.get(w) + 0.5));
          s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.len) / avg)));
        }
        if (s > 0) scored.push({ d, s });
      }
      scored.sort((a, b2) => b2.s - a.s);
      const top = scored[0]?.s || 0;
      return scored.filter((x) => x.s >= top * 0.25).slice(0, limit).map(({ d, s }) => ({
        file: { id: d.file.id, name: d.file.name, kind: d.file.kind },
        part: { n: d.part.n, label: d.part.label, title: d.part.title },
        excerpt: excerpt(d.part.text, qterms),
        score: Math.round(s * 100) / 100,
      }));
    },

    /** One file's contents page: { file, parts: [{n,label,title}] } or null. */
    contents(ref) {
      const f = resolve(ref);
      if (!f) return null;
      return { file: f, parts: (partsOf(f.id) || []).map(({ n, label, title }) => ({ n, label, title })) };
    },

    /** Parts from..to of one file: { file, parts: [{n,label,text}], total } or null. */
    read(ref, from, to) {
      const f = resolve(ref);
      if (!f) return null;
      const all = partsOf(f.id) || [];
      const a = Math.max(1, Math.floor(Number(from) || 1));
      const z = Math.min(all.length, Math.max(a, Math.floor(Number(to) || a)));
      return { file: f, parts: all.slice(a - 1, z), total: all.length };
    },

    /** Where Jarvis keeps its copy of an added file (to open it), or null. */
    originalPath(id) {
      const f = find(id);
      return f && dir ? path.join(fileDir(f.id), `original.${extOf(f.name)}`) : null;
    },

    /** One line per file for Claude's instructions (names only, never contents). '' when none. */
    forPrompt() {
      const files = loadCatalog().files;
      if (!files.length) return '';
      const size = (f) => (f.pages ? `${f.pages} pages` : `${f.parts} part${f.parts === 1 ? '' : 's'}`);
      return 'Files the owner has added (kept on the owner\'s Mac; look inside them with the file tools whenever a question or a summary needs them):\n'
        + files.map((f) => `[${f.id}] ${f.name} (${f.kind}, ${size(f)})`).join('\n');
    },

    /** Everything, for "delete all". */
    removeAll() {
      for (const f of [...loadCatalog().files]) this.remove(f.id, { save: false });
      saveCatalog();
    },
  };
}
