// Real Word files for Jarvis's own agents (docs/own-agents-plan.md, "Addition (2026-12-20)"). An agent writes
// its document as a simple web page (or Jarvis turns its Markdown answer into one); Jarvis then makes a true
// .docx with the Mac's built-in converter, /usr/bin/textutil (free, no new package).
//
// The converter only ever sees a cleaned copy: scripts, frames, embedded objects and the common remote
// pictures and style sheets are removed first. That clean-up is best effort (tester round 27 found escaped
// @import/url(), backgrounds and the like survive it); the real protection is that textutil runs with
// -noload inside Jarvis's own sandbox (server/sites/sandbox.js) with no network, reading and writing only
// the job's folder. Both were proven to fetch and read nothing in round 27.
//
// Windows has no such converter: there Jarvis builds the Word file itself (docx-build.js), from the same cleaned
// copy, without starting any program.

import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { sandboxed, sandboxEnv, sandboxAvailable } from '../sites/sandbox.js';
import { isWindows } from '../windows.js';
import { htmlToDocx } from './docx-build.js';

export const TEXTUTIL = '/usr/bin/textutil';
export const DOC_HTML = 'document.html';        // the name agents are asked to use
const TEMP_HTML = '.jarvis-word-copy.html';      // the cleaned copy (removed afterwards)
const CONVERT_MS = 60_000;

/** True when this computer can make Word files the safe way (on a Mac: textutil and the sandbox are there). */
export function docxAvailable(platform = process.platform) {
  return isWindows(platform) || process.platform === 'darwin' && fs.existsSync(TEXTUTIL) && sandboxAvailable();
}

const REMOTE = /^\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i;   // http:, https:, file:, data:, //host ... anything not inside the page
const DROP_WHOLE = ['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'noscript', 'template', 'svg', 'math'];
const LOADS = ['img', 'image', 'link', 'source', 'video', 'audio', 'track', 'input', 'picture', 'base', 'meta', 'portal'];

/**
 * A page with nothing that could load from elsewhere. Pure (tested).
 *   - scripts, frames, embedded objects, SVG and MathML go, with what they hold;
 *   - tags that load things (img, link, source, video, audio, base, meta refresh...) go when they point
 *     outside the page (any scheme or "//"), and pictures always go (a Word file from an agent has none);
 *   - CSS: @import rules and url(...) to anything outside go, in <style> and in style="...";
 *   - on* handlers go. Ordinary links (<a href>) stay: Word shows them, nothing is fetched.
 */
export function stripRemote(html) {
  let s = String(html || '');
  for (const t of DROP_WHOLE) {
    s = s.replace(new RegExp(`<${t}\\b[\\s\\S]*?<\\/${t}\\s*>`, 'gi'), '');
    s = s.replace(new RegExp(`<\\/?${t}\\b[^>]*>`, 'gi'), '');
  }
  s = s.replace(new RegExp(`<(${LOADS.join('|')})\\b[^>]*>`, 'gi'), (tag, name) => {
    if (/^(img|image|picture|base|portal)$/i.test(name)) return '';
    if (/^meta$/i.test(name)) return /http-equiv/i.test(tag) ? '' : tag;
    const urls = [...tag.matchAll(/\b(?:src|href|srcset|data|poster|xlink:href|formaction)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi)].map((m) => m[1].replace(/^["']|["']$/g, ''));
    return urls.some((u) => REMOTE.test(u) || /,\s*\S/.test(u)) || /^link$/i.test(name) ? '' : tag;
  });
  s = s.replace(/<\/(?:video|audio|picture)\s*>/gi, '');
  s = s.replace(/@import[^;]*;?/gi, '');
  s = s.replace(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi, (m, q, u) => (REMOTE.test(u) || u.trim() === '' ? 'none' : m));
  s = s.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  return s;
}

const escHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Inline Markdown: **bold**, *italic*, `code`, [words](link) -> a link. Text is escaped first. */
function inline(t) {
  return escHtml(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>');
}

/** A small Markdown to HTML converter for agents' answers: headings, lists, tables, rules, paragraphs. Pure. */
export function markdownToHtml(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let list = null;
  let para = [];
  const flushPara = () => { if (para.length) out.push(`<p>${inline(para.join(' '))}</p>`); para = []; };
  const closeList = () => { if (list) out.push(`</${list}>`); list = null; };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (!line.trim()) { flushPara(); closeList(); continue; }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { flushPara(); closeList(); out.push(`<h${m[1].length}>${inline(m[2].trim())}</h${m[1].length}>`); continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flushPara(); closeList(); out.push('<hr>'); continue; }
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] || '')) {
      flushPara(); closeList();
      const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
      const rows = [`<tr>${cells(line).map((c) => `<th>${c}</th>`).join('')}</tr>`];
      i += 1;
      while (i + 1 < lines.length && /^\s*\|.*\|\s*$/.test(lines[i + 1])) { i += 1; rows.push(`<tr>${cells(lines[i]).map((c) => `<td>${c}</td>`).join('')}</tr>`); }
      out.push(`<table border="1" cellpadding="4">${rows.join('')}</table>`);
      continue;
    }
    if ((m = /^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/.exec(line))) {
      flushPara();
      const kind = m[1] ? 'ol' : 'ul';
      if (list !== kind) { closeList(); out.push(`<${kind}>`); list = kind; }
      out.push(`<li>${inline(m[2])}</li>`);
      continue;
    }
    closeList();
    para.push(line.trim());
  }
  flushPara();
  closeList();
  return out.join('\n');
}

/** A whole page around a body, with the title. Pure. */
export function wrapHtml(title, body) {
  return `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><title>${escHtml(title)}</title></head><body>\n${body}\n</body></html>\n`;
}

/** The page an agent wrote for the document: document.html, else its newest top-level .html, or null. */
export function findAgentPage(folder) {
  const ok = (p) => { try { const st = fs.lstatSync(p); return st.isFile() && st.size < 5 * 1024 * 1024; } catch { return false; } };
  const first = path.join(folder, DOC_HTML);
  if (ok(first)) return first;
  try {
    return fs.readdirSync(folder).filter((n) => /\.html?$/i.test(n) && !n.startsWith('.')).map((n) => path.join(folder, n)).filter(ok)
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] || null;
  } catch { return null; }
}

/** "Comparing accountants in Birmingham.docx": a safe file name from the job's title. */
export function docxName(title) {
  const base = String(title || 'Document').replace(/[^\p{L}\p{N} ,._()'-]/gu, ' ').replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 80);
  return `${base || 'Document'}.docx`;
}

/** Runs textutil in the sandbox: network off, only the job folder readable and writable. Resolves { code, stderr }. */
function runConverter(folder, input, output, { exec = execFile, timeoutMs = CONVERT_MS } = {}) {
  const args = ['-convert', 'docx', '-noload', '-nostore', '-timeout', '1', '-format', 'html', '-inputencoding', 'UTF-8', '-output', output, input];
  const [cmd, full] = sandboxed(TEXTUTIL, args, { write: [folder], net: 'none' });
  return new Promise((resolve) => {
    exec(cmd, full, { cwd: folder, env: sandboxEnv({ home: folder, tmp: folder }), timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 },
      (err, _out, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stderr: String(stderr || '') }));
  });
}

/**
 * Make the job's Word file. `page` is the agent's page (a path inside `folder`, from findAgentPage) or null,
 * then `markdown` (its answer) is used. Resolves { ok, file } or { ok: false, why } ('unavailable' | 'failed').
 */
export async function makeDocx({ folder, title, page = null, markdown = '', exec, available = docxAvailable, logs = null, platform = process.platform }) {
  if (!available()) return { ok: false, why: 'unavailable' };
  const raw = page ? fs.readFileSync(page, 'utf8') : '';
  const html = page && /<(body|p|h[1-6]|table|ul|ol|div)\b/i.test(raw)
    ? (/<html\b/i.test(raw) ? raw : wrapHtml(title, raw))
    : wrapHtml(title, markdownToHtml(markdown || raw));
  const temp = path.join(folder, TEMP_HTML);
  const file = path.join(folder, docxName(title));
  if (isWindows(platform)) {
    try {
      fs.writeFileSync(file, await htmlToDocx(stripRemote(html), { title }), { mode: 0o600 });
      return { ok: true, file };
    } catch (err) {
      logs?.error('agents', `making the Word file failed (${err.code || err.name || 'error'})`);
      return { ok: false, why: 'failed' };
    }
  }
  try {
    fs.writeFileSync(temp, stripRemote(html), { mode: 0o600 });
    const r = await runConverter(folder, temp, file, { exec });
    let size = 0;
    try { size = fs.lstatSync(file).size; } catch { /* not made */ }
    if (r.code !== 0 || size === 0) {
      logs?.error('agents', `making the Word file failed (code ${r.code})`);
      try { fs.rmSync(file, { force: true }); } catch { /* none */ }
      return { ok: false, why: 'failed' };
    }
    fs.chmodSync(file, 0o600);
    return { ok: true, file };
  } finally {
    try { fs.rmSync(temp, { force: true }); } catch { /* none */ }
  }
}
