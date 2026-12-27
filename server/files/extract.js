// Turning an added file into numbered parts, on this Mac (no Claude, no cost).
//
// Every file becomes an ordered list of parts, each one something a person would point at:
//   PDF          a page ("page 4"); a very long page is split ("page 4, part 2")
//   Word, text   a section under a heading; long sections are split into pieces
//   PowerPoint   a slide, with its speaker notes
//   Excel, CSV   a block of rows from one sheet, always with that sheet's column headings
// Parts are kept short (about 350 words) so a search hit, or "read part 4", is a small read.
// Nothing here runs anything found in a file: Office files are zip folders of text and are only
// read as text; PDFs are read with Mozilla's pdf.js with scripts and fonts off.

import JSZip from 'jszip';

export const KINDS = {
  pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', xlsx: 'Excel', csv: 'CSV', tsv: 'CSV',
  txt: 'Text', md: 'Text', markdown: 'Text',
};
// Formats people often have that Jarvis can't read, with what to do instead (plain words for the page).
export const UNSUPPORTED = {
  doc: 'This is an old Word file. Open it in Word or Pages and save it as .docx, then add that.',
  xls: 'This is an old Excel file. Open it in Excel or Numbers and save it as .xlsx, then add that.',
  ppt: 'This is an old PowerPoint file. Open it in PowerPoint or Keynote and save it as .pptx, then add that.',
  pages: 'Pages files can’t be read. In Pages choose File, Export To, Word, then add the .docx.',
  numbers: 'Numbers files can’t be read. In Numbers choose File, Export To, Excel, then add the .xlsx.',
  key: 'Keynote files can’t be read. In Keynote choose File, Export To, PowerPoint, then add the .pptx.',
};

export const PART_WORDS = 350;            // a part is at most about this many words
export const MAX_TEXT_CHARS = 4_000_000;  // per file: past this, the rest isn't indexed (and the page says so)
const ROWS_PER_PART = 25;

export const extOf = (name) => (String(name).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';

/** Clear readable text: no runs of spaces or blank lines. */
const tidy = (s) => String(s).replace(/\r/g, '').replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const words = (s) => (String(s).match(/\S+/g) || []).length;
const short = (s, n = 70) => { const t = tidy(s).split('\n')[0]; return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

/** Split long text into pieces of about PART_WORDS words, at paragraph or sentence ends. */
export function splitText(text, max = PART_WORDS) {
  const t = tidy(text);
  if (!t) return [];
  if (words(t) <= max) return [t];
  const out = [];
  let cur = '';
  const pieces = t.split(/\n+/).flatMap((p) => (words(p) > max ? p.split(/(?<=[.!?])\s+/) : [p]));
  for (const p of pieces) {
    const chunk = words(p) > max ? (p.match(new RegExp(`(\\S+\\s*){1,${max}}`, 'g')) || [p]) : [p];
    for (const c of chunk) {
      if (cur && words(cur) + words(c) > max) { out.push(cur.trim()); cur = ''; }
      cur += (cur ? '\n' : '') + c;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** One unit (a page, a section, a slide) as one or more parts. */
function pushUnit(parts, label, title, text) {
  const pieces = splitText(text);
  pieces.forEach((p, i) => parts.push({ label: pieces.length > 1 ? `${label}, part ${i + 1} of ${pieces.length}` : label, title: title || short(p), text: p }));
}

// ---------------------------------------------------------------- XML (Office files)
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const unXml = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n < 0x110000 ? String.fromCodePoint(n) : ''; }
  return ENT[e.toLowerCase()] ?? m;
});
const all = (xml, re) => [...String(xml).matchAll(re)];
const attr = (tag, name) => { const m = new RegExp(`\\b${name}="([^"]*)"`).exec(tag); return m ? unXml(m[1]) : ''; };
/** The text in <x:t>…</x:t> runs, with tabs and line breaks. */
function runText(xml, t = 'w') {
  let s = '';
  for (const m of all(xml, new RegExp(`<${t}:t(?:\\s[^>]*)?>([\\s\\S]*?)</${t}:t>|<${t}:tab\\s*/>|<${t}:br\\s*/>|<${t}:cr\\s*/>`, 'g'))) {
    s += m[1] !== undefined ? unXml(m[1]) : m[0].includes('tab') ? '\t' : '\n';
  }
  return s;
}
async function zipText(zip, name) { const f = zip.file(name); return f ? f.async('string') : ''; }
const relsMap = (xml) => Object.fromEntries(all(xml, /<Relationship\b[^>]*>/g).map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
const joinPath = (dir, target) => {
  if (target.startsWith('/')) return target.slice(1);
  const parts = dir.split('/').filter(Boolean);
  for (const seg of target.split('/')) { if (seg === '..') parts.pop(); else if (seg !== '.') parts.push(seg); }
  return parts.join('/');
};

// ---------------------------------------------------------------- Word
async function readDocx(zip) {
  const xml = await zipText(zip, 'word/document.xml');
  if (!xml) throw Object.assign(new Error('no document.xml'), { kind: 'damaged' });
  const body = xml.replace(/<w:del\b[\s\S]*?<\/w:del>/g, '');   // tracked deletions aren't part of the text
  const parts = [];
  let heading = '';
  let buf = [];
  const flush = () => { if (buf.length) pushUnit(parts, heading ? `section “${short(heading, 60)}”` : (parts.length ? 'text' : 'start'), heading, buf.join('\n')); buf = []; };
  // Tables: each row on one line, cells separated by " | ".
  const blocks = all(body, /<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>/g);
  for (const [b] of blocks) {
    if (b.startsWith('<w:tbl')) {
      for (const [row] of all(b, /<w:tr\b[\s\S]*?<\/w:tr>/g)) {
        const cells = all(row, /<w:tc\b[\s\S]*?<\/w:tc>/g).map(([c]) => tidy(all(c, /<w:p\b[\s\S]*?<\/w:p>/g).map(([p]) => runText(p)).join(' ')));
        if (cells.some(Boolean)) buf.push(cells.join(' | '));
      }
      continue;
    }
    const style = (/<w:pStyle\s+w:val="([^"]*)"/.exec(b) || [])[1] || '';
    const text = tidy(runText(b));
    if (!text) continue;
    if (/^(heading\s?\d|title|kop|titre|überschrift)/i.test(style) && text.length < 200) { flush(); heading = text; continue; }
    buf.push(text);
  }
  flush();
  return { parts };
}

// ---------------------------------------------------------------- PowerPoint
async function readPptx(zip) {
  const pres = await zipText(zip, 'ppt/presentation.xml');
  const rels = relsMap(await zipText(zip, 'ppt/_rels/presentation.xml.rels'));
  let slides = all(pres, /<p:sldId\b[^>]*>/g).map((m) => rels[attr(m[0], 'r:id')]).filter(Boolean).map((t) => joinPath('ppt', t));
  if (!slides.length) {   // no order given: by number
    slides = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]));
  }
  const parts = [];
  let n = 0;
  for (const file of slides) {
    n++;
    const xml = await zipText(zip, file);
    if (!xml) continue;
    let title = '';
    const lines = [];
    for (const [sp] of all(xml, /<p:(?:sp|graphicFrame)\b[\s\S]*?<\/p:(?:sp|graphicFrame)>/g)) {
      const paras = all(sp, /<a:p\b[\s\S]*?<\/a:p>/g).map(([p]) => tidy(runText(p, 'a'))).filter(Boolean);
      if (!paras.length) continue;
      if (!title && /<p:ph\b[^>]*type="(?:title|ctrTitle)"/.test(sp)) title = paras.join(' ');
      else lines.push(...paras);
    }
    // Speaker notes: the notes page's body text (not its slide number or the slide picture).
    const slideRels = relsMap(await zipText(zip, file.replace(/slides\/(slide\d+\.xml)$/, 'slides/_rels/$1.rels')));
    const notesTarget = Object.values(slideRels).find((t) => /notesSlide/.test(t));
    let notes = '';
    if (notesTarget) {
      const nx = await zipText(zip, joinPath(file.replace(/\/[^/]+$/, ''), notesTarget));
      notes = all(nx, /<p:sp\b[\s\S]*?<\/p:sp>/g).filter(([sp]) => /<p:ph\b[^>]*type="body"/.test(sp))
        .map(([sp]) => all(sp, /<a:p\b[\s\S]*?<\/a:p>/g).map(([p]) => tidy(runText(p, 'a'))).filter(Boolean).join('\n')).join('\n');
    }
    const text = [title && `Title: ${title}`, ...lines, notes && `Speaker notes: ${notes}`].filter(Boolean).join('\n');
    if (text) pushUnit(parts, `slide ${n}`, title || short(lines[0] || notes), text);
  }
  return { parts };
}

// ---------------------------------------------------------------- Excel and CSV
// Excel stores dates as day numbers; these number formats mean "show as a date".
const DATE_FORMAT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
const isDateCode = (code) => /[dmy]/i.test(String(code).replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) && !/^0|#/.test(code);
const colIndex = (ref) => { let n = 0; for (const ch of String(ref).replace(/\d+/g, '').toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
const colName = (i) => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
function excelDate(serial) {
  const ms = Math.round((Number(serial) - 25569) * 86400000);
  if (!Number.isFinite(ms)) return String(serial);
  const d = new Date(ms);
  const iso = d.toISOString();
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.slice(0, 16).replace('T', ' ');
}
const cleanNumber = (v) => { const n = Number(v); return Number.isFinite(n) && String(v).length > 15 ? String(Number(n.toPrecision(12))) : String(v); };

/** Rows of one sheet as parts: "Row 5: Name: Boiler service · Price: 85", headings kept with every block. */
function sheetParts(parts, sheet, rows) {
  const filled = rows.filter((r) => r.cells.some((c) => c !== ''));
  if (!filled.length) return;
  // The heading row: the first row with two or more text cells (or the first row at all).
  const headerAt = filled.slice(0, 10).findIndex((r) => r.cells.filter((c) => c && !/^-?[\d.,]+$/.test(c)).length >= 2);
  const header = headerAt >= 0 ? filled[headerAt].cells : null;
  const dataRows = headerAt >= 0 ? filled.slice(headerAt + 1) : filled;
  const name = (i) => (header && header[i] ? header[i] : `Column ${colName(i)}`);
  const lineOf = (r) => `Row ${r.n}: ${r.cells.map((c, i) => (c === '' ? '' : `${name(i)}: ${c}`)).filter(Boolean).join(' · ')}`;
  const intro = `Sheet “${sheet}”.${header ? ` Columns: ${header.filter(Boolean).join(' | ')}.` : ''}`;
  if (!dataRows.length) { parts.push({ label: `sheet “${sheet}”`, title: intro, text: intro }); return; }
  let block = [];
  let size = 0;
  const flush = () => {
    if (!block.length) return;
    const from = block[0].n; const to = block.at(-1).n;
    parts.push({ label: `sheet “${sheet}”, rows ${from}–${to}`, title: `${sheet} rows ${from}–${to}`, text: `${intro}\n${block.map(lineOf).join('\n')}` });
    block = []; size = 0;
  };
  for (const r of dataRows) {
    const len = lineOf(r).length;
    if (block.length && (block.length >= ROWS_PER_PART || size + len > 2400)) flush();
    block.push(r); size += len;
  }
  flush();
}

async function readXlsx(zip) {
  const wb = await zipText(zip, 'xl/workbook.xml');
  if (!wb) throw Object.assign(new Error('no workbook.xml'), { kind: 'damaged' });
  const rels = relsMap(await zipText(zip, 'xl/_rels/workbook.xml.rels'));
  const shared = all(await zipText(zip, 'xl/sharedStrings.xml'), /<si\b[\s\S]*?<\/si>/g)
    .map(([si]) => tidy(all(si.replace(/<rPh\b[\s\S]*?<\/rPh>/g, ''), /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g).map((m) => unXml(m[1])).join('')));
  // Which cell styles are dates.
  const styles = await zipText(zip, 'xl/styles.xml');
  const custom = Object.fromEntries(all(styles, /<numFmt\b[^>]*>/g).map(([t]) => [Number(attr(t, 'numFmtId')), attr(t, 'formatCode')]));
  const xfs = (/<cellXfs\b[\s\S]*?<\/cellXfs>/.exec(styles) || [''])[0];
  const dateStyle = all(xfs, /<xf\b[^>]*>/g).map(([t]) => { const id = Number(attr(t, 'numFmtId')); return DATE_FORMAT_IDS.has(id) || (custom[id] && isDateCode(custom[id])); });
  const parts = [];
  for (const [tag] of all(wb, /<sheet\b[^>]*>/g)) {
    const name = attr(tag, 'name') || 'Sheet';
    if (/state="(hidden|veryHidden)"/.test(tag)) continue;
    const target = rels[attr(tag, 'r:id')];
    if (!target) continue;
    const xml = await zipText(zip, joinPath('xl', target));
    const rows = [];
    for (const [row] of all(xml, /<row\b[\s\S]*?(?:<\/row>|\/>)/g)) {
      const n = Number(attr(row.slice(0, row.indexOf('>') + 1), 'r')) || rows.length + 1;
      const cells = [];
      for (const [c] of all(row, /<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g)) {
        const open = c.slice(0, c.indexOf('>') + 1);
        const i = colIndex(attr(open, 'r') || colName(cells.length));
        if (i < 0 || i > 200) continue;
        const t = attr(open, 't');
        const v = (/<v>([\s\S]*?)<\/v>/.exec(c) || [])[1];
        let val = '';
        if (t === 's') val = shared[Number(v)] ?? '';
        else if (t === 'inlineStr') val = tidy(all(c, /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g).map((m) => unXml(m[1])).join(''));
        else if (t === 'b') val = v === '1' ? 'TRUE' : v === '0' ? 'FALSE' : '';
        else if (v !== undefined) val = t === 'str' || t === 'e' ? unXml(v) : dateStyle[Number(attr(open, 's'))] ? excelDate(v) : cleanNumber(unXml(v));
        while (cells.length < i) cells.push('');
        cells[i] = tidy(val);
      }
      rows.push({ n, cells });
    }
    sheetParts(parts, name, rows);
  }
  return { parts };
}

/** A CSV line reader that copes with quotes, commas inside quotes and line breaks inside quotes. */
export function parseCsv(text) {
  const src = String(text).replace(/^\uFEFF/, '');
  const firstLine = src.split('\n', 1)[0];
  const delim = [',', ';', '\t'].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = []; let cell = ''; let q = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (q) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && src[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// ---------------------------------------------------------------- text and Markdown
function readText(text) {
  const parts = [];
  let heading = '';
  let buf = [];
  const flush = () => { if (buf.join('').trim()) pushUnit(parts, heading ? `section “${short(heading, 60)}”` : (parts.length ? 'text' : 'start'), heading, buf.join('\n')); buf = []; };
  for (const line of String(text).replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const h = /^#{1,6}\s+(.+?)\s*#*$/.exec(line);
    if (h) { flush(); heading = h[1]; continue; }
    buf.push(line);
  }
  flush();
  return { parts };
}

// ---------------------------------------------------------------- PDF
let pdfjs = null;
async function readPdf(bytes) {
  pdfjs ||= await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes), isEvalSupported: false, disableFontFace: true, useSystemFonts: false,
    stopAtErrors: false, verbosity: 0,
  });
  const doc = await task.promise;
  const parts = [];
  let empty = 0;
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      let s = '';
      for (const it of content.items) s += (it.str || '') + (it.hasEOL ? '\n' : (it.str && !/\s$/.test(it.str) ? ' ' : ''));
      const text = tidy(s);
      if (!text) { empty++; continue; }
      pushUnit(parts, `page ${p}`, short(text), text);
      page.cleanup();
    }
  } finally { await task.destroy(); }
  const warning = !parts.length ? 'scanned'
    : empty > doc.numPages / 2 ? 'some-scanned' : null;
  return { parts, pages: doc.numPages, warning };
}

/**
 * Read one file. Resolves { kind, parts: [{ n, label, title, text }], warning? }.
 * Throws an error with `kind`: 'unsupported' (with `advice`), 'damaged', 'locked' (password PDF), 'empty'.
 */
export async function extractFile(name, bytes) {
  const ext = extOf(name);
  if (UNSUPPORTED[ext]) throw Object.assign(new Error('unsupported'), { kind: 'unsupported', advice: UNSUPPORTED[ext] });
  if (!KINDS[ext]) throw Object.assign(new Error('unsupported'), { kind: 'unsupported', advice: 'Jarvis can read PDF, Word (.docx), PowerPoint (.pptx), Excel (.xlsx), CSV and text files.' });
  let out;
  try {
    if (ext === 'pdf') out = await readPdf(bytes);
    else if (ext === 'csv' || ext === 'tsv') {
      const rows = parseCsv(Buffer.from(bytes).toString('utf8')).map((cells, i) => ({ n: i + 1, cells: cells.map((c) => tidy(c)) }));
      out = { parts: [] };
      sheetParts(out.parts, name.replace(/\.[^.]+$/, ''), rows);
    } else if (ext === 'txt' || ext === 'md' || ext === 'markdown') out = readText(Buffer.from(bytes).toString('utf8'));
    else {
      let zip;
      try { zip = await JSZip.loadAsync(bytes); } catch { throw Object.assign(new Error('not a zip'), { kind: 'damaged' }); }
      out = ext === 'docx' ? await readDocx(zip) : ext === 'pptx' ? await readPptx(zip) : await readXlsx(zip);
    }
  } catch (err) {
    if (err.kind) throw err;
    if (err?.name === 'PasswordException') throw Object.assign(new Error('password'), { kind: 'locked' });
    throw Object.assign(new Error(err?.message || 'unreadable'), { kind: 'damaged' });
  }
  // Very large files: keep the first MAX_TEXT_CHARS of text and say so.
  let total = 0; let cut = false;
  const parts = [];
  for (const p of out.parts) {
    if (total + p.text.length > MAX_TEXT_CHARS) { cut = true; break; }
    total += p.text.length;
    parts.push({ n: parts.length + 1, label: p.label, title: short(p.title || p.text), text: p.text });
  }
  if (!parts.length) {
    if (out.warning === 'scanned') throw Object.assign(new Error('scanned'), { kind: 'scanned' });
    throw Object.assign(new Error('empty'), { kind: 'empty' });
  }
  return { kind: KINDS[ext], parts, pages: out.pages || null, warning: cut ? 'cut' : out.warning || null };
}
