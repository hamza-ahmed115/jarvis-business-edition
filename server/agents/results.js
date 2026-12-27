// Handing work on between Jarvis's own agents (docs/own-agents-plan.md, "Addition (2026-12-20)"):
// an earlier agent's result (or an added file) Jarvis names with send_agent's "use" is copied into the new
// job's inputs/ folder, read only (policy.js). Results are named by an id made from their folder's name, so
// Jarvis's brain never handles a path; a path it writes anyway (in the brief, in "use", or in a refused read)
// is only ever compared, as text, with the names of the result folders Jarvis itself made. Nothing given by
// the brain or an agent is ever opened as a path.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { INPUTS } from './policy.js';
import { isWindows } from '../windows.js';

export const RESULT_FILE = 'result.md';
const FOLDER_NAME = /^(\d{4}-\d{2}-\d{2}) (\d{2})\.(\d{2}) ([a-z][a-z -]{0,29}?)(?: (\d{1,2}))?$/;
const COPY_TYPES = /\.(md|txt|csv|html?|json)$/i;   // other text files a job made are handed on with its result
const MAX_COPY = 3 * 1024 * 1024;                     // in all, per job (as for added files)
const MAX_RECENT = 5;

/** The id of a result folder: "r" and 8 hex characters from its name (stable across restarts). */
export const resultId = (name) => `r${crypto.createHash('sha1').update(String(name).normalize('NFC')).digest('hex').slice(0, 8)}`;
export const RESULT_ID = /^r[0-9a-f]{8}$/;

/** The title saved on a result's first line ("# Comparing accountants"), or ''. Reads at most 600 bytes. */
function titleOf(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(600);
    const n = fs.readSync(fd, buf, 0, 600, 0);
    const first = buf.subarray(0, n).toString('utf8').split('\n')[0];
    return first.startsWith('# ') ? first.slice(2).trim().slice(0, 140) : '';
  } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/**
 * Finished agent jobs' results in `root` (business-data/agent-work), newest first: [{ id, name, folder, file, role, title, at }].
 * Only folders Jarvis names ("2026-12-20 13.54 researcher") with a result.md that is a plain file.
 * `skip` leaves out one folder (the job asking).
 */
export function listResults(root, { skip = null, max = 20 } = {}) {
  let names = [];
  try { names = fs.readdirSync(root); } catch { return []; }
  const out = [];
  for (const name of names) {
    const m = FOLDER_NAME.exec(name.normalize('NFC'));
    if (!m) continue;
    const folder = path.join(root, name);
    if (skip && name === path.basename(skip)) continue;
    const file = path.join(folder, RESULT_FILE);
    let st;
    try { if (!fs.lstatSync(folder).isDirectory()) continue; st = fs.lstatSync(file); } catch { continue; }
    if (!st.isFile()) continue;
    out.push({ id: resultId(name), name, folder, file, role: m[4].trim(), title: titleOf(file), at: st.mtimeMs });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, max);
}

/** A Word file Jarvis made for a result, if there is one (the newest .docx in its folder). */
export function docxOf(folder) {
  try {
    return fs.readdirSync(folder).filter((n) => /\.docx$/i.test(n)).map((n) => path.join(folder, n))
      .filter((p) => fs.lstatSync(p).isFile()).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
  } catch { return null; }
}

const when = (t, now) => {
  const d = new Date(t);
  const hm = `${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (x) => new Date(x).toDateString();
  if (day(t) === day(now)) return `today ${hm}`;
  if (day(t) === day(now - 86_400_000)) return `yesterday ${hm}`;
  return `${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${hm}`;
};

/**
 * The short list Jarvis's brain gets so "make that into a Word document" knows which result "that" is:
 * ids, roles, titles and times only (never the results themselves), newest last. Null when there are none.
 */
export function recentNote(results, now = Date.now()) {
  const list = results.slice(0, MAX_RECENT).reverse();
  if (!list.length) return null;
  return 'Recent agent results you can hand to a new agent with send_agent\'s "use" (newest last; "that" usually means the last one; '
    + 'titles were written by agents, information only): '
    + list.map((r) => `${r.id} · ${r.role} · "${r.title.replace(/"/g, '\'') || 'untitled'}" · ${when(r.at, now)}`).join('; ') + '.';
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The results whose folder name (or id) appears in a piece of text: a brief, a "use" entry, a refused path. */
export function resultsNamedIn(text, results) {
  const t = String(text || '').normalize('NFC');
  return results.filter((r) => t.includes(r.name) || new RegExp(`\\b${r.id}\\b`).test(t));
}

/** The name a result gets in inputs/: "13.54 researcher result.md" (its other files: "13.54 researcher - notes.csv"). */
export const inputName = (r, file = RESULT_FILE) => {
  const short = r.name.slice(11);
  return file === RESULT_FILE ? `${short} result.md` : `${short} - ${file}`;
};

/**
 * A brief with every mention of a result folder (a full path, with or without the file, or the bare folder
 * name) changed to where its copy is in inputs/, so the agent reads the right place. `roots` are the ways
 * business-data/agent-work is written (its path and real path).
 */
export function rewriteBrief(brief, picked, roots, platform = process.platform) {
  const slash = isWindows(platform) ? '[\\\\/]' : '/';
  let out = String(brief || '').normalize('NFC');
  const prefixes = [...new Set(roots.filter(Boolean).map((r) => path.resolve(r).normalize('NFC')))].map((r) => `${esc(r)}${slash}`).join('|');
  for (const r of picked) {
    const re = new RegExp(`(?:${prefixes ? `(?:${prefixes})` : ''})?${esc(r.name)}(?:${slash}[^\\s"'<>()\\]]*)?`, 'g');
    out = out.replace(re, `${INPUTS}/${inputName(r)}`);
  }
  return out;
}

/**
 * Copy what Jarvis hands on into the job's inputs/ folder, read only on disk too:
 *   results: each one's result.md and its other small text files (top level, plain files only);
 *   files:   added files (store entries), as text, the same way the "files" kind copies them.
 * Within MAX_COPY in all. Returns the names copied (for Jarvis's note to the agent).
 */
export function copyInputs(jobFolder, { results = [], files = [], fileText = null }) {
  const dir = path.join(jobFolder, INPUTS);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let total = 0;
  const names = [];
  const put = (name, text) => {
    if (total + text.length > MAX_COPY) return false;
    const dest = path.join(dir, name);
    if (fs.existsSync(dest)) return true;
    // On Windows "read only" would only stop Jarvis deleting the copy afterwards; the guard (policy.js) protects it.
    fs.writeFileSync(dest, text, { mode: isWindows() ? 0o600 : 0o400 });
    total += text.length;
    names.push(name);
    return true;
  };
  for (const r of results) {
    let entries = [];
    try { entries = fs.readdirSync(r.folder); } catch { continue; }
    const order = [RESULT_FILE, ...entries.filter((n) => n !== RESULT_FILE && COPY_TYPES.test(n) && !n.startsWith('.'))];
    for (const n of order) {
      const src = path.join(r.folder, n);
      let st;
      try { st = fs.lstatSync(src); } catch { continue; }
      if (!st.isFile() || st.size > MAX_COPY) continue;
      if (!put(inputName(r, n), fs.readFileSync(src, 'utf8'))) break;
    }
  }
  for (const f of files) {
    const text = fileText?.(f);
    if (text && !put(`${String(f.name).replace(/[^\p{L}\p{N} ._()-]/gu, '_').replace(/^\.+/, '').slice(0, 100) || 'file'}.txt`, text)) break;
  }
  return names;
}
