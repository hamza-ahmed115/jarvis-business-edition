// One small JSON file per feature in <data folder>/autopilot/, on this computer only. Without a root (tests) it stays in
// working memory. `epoch` goes up on "Delete everything", so work that ends afterwards never writes anything back.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeJsonFile } from '../reminders.js';

export const newId = (p) => `${p}${crypto.randomBytes(5).toString('hex')}`;

const isRow = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const sameKind = (v, like) => (like === null ? true : Array.isArray(like) ? Array.isArray(v) : typeof like === 'number' ? Number.isFinite(v) : isRow(like) ? isRow(v) : typeof v === typeof like);
/** A row check: these fields are text. */
export const texts = (...keys) => (r) => isRow(r) && keys.every((k) => typeof r[k] === 'string');

/**
 * `ok`: a check per field (a field that fails it starts empty again). `rows`: a check per entry of a list (only that entry
 * is dropped). So a damaged or hand-edited file can never stop an answer or lift a limit.
 */
export function createStore({ root = null, name, empty, ok = {}, rows = {}, logs = null }) {
  const file = root ? path.join(root, 'autopilot', `${name}.json`) : null;
  let data = empty();
  let epoch = 0;
  function read(raw) {
    const out = empty();
    if (!isRow(raw)) return out;
    let bad = false;
    for (const [k, like] of Object.entries(out)) {
      if (!Object.hasOwn(raw, k) || raw[k] === like) continue;
      if (!sameKind(raw[k], like) || (ok[k] && !ok[k](raw[k]))) { bad = true; continue; }
      out[k] = rows[k] ? raw[k].filter(rows[k]) : raw[k];
      if (rows[k] && out[k].length !== raw[k].length) bad = true;
    }
    if (bad) logs?.error('autopilot', `some of ${name}.json could not be used`);
    return out;
  }
  try { if (file) data = read(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (err) {
    if (err.code !== 'ENOENT') logs?.error('autopilot', `could not read ${name}.json (${err.code || 'unreadable'})`);
  }
  return {
    get data() { return data; },
    get epoch() { return epoch; },
    /** Change a copy; it counts only once it is saved. `since`: the epoch the work started in. */
    commit(change, since = epoch) {
      if (since !== epoch) return { ok: false, kind: 'gone' };
      const next = structuredClone(data);
      const out = change(next);
      if (out?.ok === false) return out;
      if (!writeJsonFile(root, file, next, logs, 'autopilot')) return { ok: false, kind: 'save' };
      data = next;
      return { ok: true, ...(out || {}) };
    },
    reset() { epoch += 1; data = empty(); },
  };
}

/** The JSON object in Claude's reply, or null. */
export function jsonIn(text) {
  const s = String(text || '');
  const a = s.indexOf('{'); const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { const v = JSON.parse(s.slice(a, b + 1)); return v && typeof v === 'object' ? v : null; } catch { return null; }
}

/** A failed Claude call as the page's plain kinds. */
export const claudeKind = (err) => (['key', 'paused'].includes(err?.kind) ? err.kind : String(err?.kind || '').startsWith('google') ? err.kind : 'claude');
