// A web page to a Word file, in plain JavaScript, for computers without the Mac's built-in converter (Windows;
// docx.js). No program is started and nothing is fetched: only text, headings, lists, tables, bold, italic, underline,
// code and ordinary web links are read from the page; everything else (pictures, styles, scripts) is left out.
// A .docx is a zip of XML files, made here with jszip, which Jarvis already uses to read them.

import JSZip from 'jszip';

const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const PAGE_WIDTH = 9026;            // A4 with 2.54 cm margins, in twentieths of a point
const MAX_LIST_LEVEL = 8;

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', bull: '•', middot: '·', pound: '£', euro: '€', yen: '¥', cent: '¢', deg: '°', times: '×', divide: '÷',
  frac12: '½', frac14: '¼', frac34: '¾', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç', uuml: 'ü', ouml: 'ö', auml: 'ä', rarr: '→', larr: '←', check: '✓' };

/** "&pound;5 &amp; up" -> "£5 & up". An entity it doesn't know stays as written. */
export function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,30});/gi, (all, e) => {
    if (e[0] !== '#') return NAMED[e] ?? NAMED[e.toLowerCase()] ?? all;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
  });
}

/** Text as XML: escaped, without the characters XML forbids (one of them makes Word call the file damaged). */
export function xmlText(text) {
  return String(text)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const attr = (attrs, name) => {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)`, 'i').exec(attrs || '');
  return m ? decodeEntities(m[1].replace(/^["']|["']$/g, '')) : '';
};
/** A small whole number from an attribute (colspan, rowspan, start). */
const count = (attrs, name, max) => { const n = parseInt(attr(attrs, name), 10); return n > 0 ? Math.min(n, max) : 1; };

const SKIP = 'script|style|title|template|noscript|svg|math|iframe|object|select|textarea';
const TOKEN = new RegExp(`<!--[\\s\\S]*?(?:-->|$)|<(${SKIP})\\b[^>]*>[\\s\\S]*?(?:<\\/\\1\\s*>|$)|<!(?:[^>]*)>|<(\\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|[^<]+|<`, 'gi');
const BLOCKS = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'address', 'figure', 'figcaption', 'dl', 'dt', 'dd',
  'form', 'fieldset', 'details', 'summary', 'body', 'html', 'caption', 'center', 'thead', 'tbody', 'tfoot']);
const INLINE = { b: 'bold', strong: 'bold', i: 'italic', em: 'italic', cite: 'italic', u: 'underline', ins: 'underline', s: 'strike', del: 'strike', code: 'code', kbd: 'code', samp: 'code', sub: 'sub', sup: 'sup' };

/** Reads the page into Word's document.xml body. Returns { body, links: [address], orderedLists: [start] }. */
export function pageToWord(html) {
  const links = [];
  const orderedLists = [];
  const on = {};                       // how many open tags ask for bold, italic...
  let link = 0;                        // the open web link (its number), or 0
  let block = { style: '', quote: 0, pre: 0 };
  const lists = [];                    // open lists: { num, level }
  let itemStart = false;               // the next paragraph is the start of a list item
  let out = [];                        // where finished paragraphs and tables go: the page, or a table cell
  let runs = [];
  let lastSpace = true;                // spaces run together, as on a web page
  const tables = [];

  const runXml = (inner) => {
    const p = [];
    if (link) p.push('<w:rStyle w:val="Hyperlink"/>');
    if (on.code || block.pre) p.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>');
    if (on.bold) p.push('<w:b/>');
    if (on.italic) p.push('<w:i/>');
    if (on.strike) p.push('<w:strike/>');
    if (on.underline) p.push('<w:u w:val="single"/>');
    if (on.sub || on.sup) p.push(`<w:vertAlign w:val="${on.sup ? 'superscript' : 'subscript'}"/>`);
    return `<w:r>${p.length ? `<w:rPr>${p.join('')}</w:rPr>` : ''}${inner}</w:r>`;
  };
  const push = (inner) => {
    const r = runXml(inner);
    const last = runs.at(-1);
    if (!link) runs.push(r);
    else if (last?.link === link) last.xml += r;
    else runs.push({ link, xml: r });
  };
  const addText = (raw) => {
    const t = decodeEntities(raw);
    if (block.pre) {
      t.replace(/\r\n?/g, '\n').split('\n').forEach((line, i) => {
        if (i) push('<w:br/>');
        if (line) push(`<w:t xml:space="preserve">${xmlText(line.replace(/\t/g, '    '))}</w:t>`);
      });
      lastSpace = false;
      return;
    }
    let s = t.replace(/[ \t\r\n\f]+/g, ' ');
    if (lastSpace) s = s.replace(/^ /, '');
    if (!s) return;
    lastSpace = s.endsWith(' ');
    push(`<w:t xml:space="preserve">${xmlText(s)}</w:t>`);
  };
  /** Ends the paragraph being written, if it has anything in it. */
  const endPara = () => {
    if (!runs.length) { lastSpace = true; return; }
    const list = lists.at(-1);
    const p = [];
    if (block.style) p.push(`<w:pStyle w:val="${block.style}"/>`);
    else if (list) p.push('<w:pStyle w:val="ListParagraph"/>');
    else if (block.quote) p.push('<w:pStyle w:val="Quote"/>');
    if (list && !block.style) {
      if (itemStart) p.push(`<w:numPr><w:ilvl w:val="${list.level}"/><w:numId w:val="${list.num}"/></w:numPr>`);
      else p.push(`<w:ind w:left="${720 * (list.level + 1)}"/>`);
      itemStart = false;
    }
    const inner = runs.map((r) => (typeof r === 'string' ? r : `<w:hyperlink r:id="link${r.link}" w:history="1">${r.xml}</w:hyperlink>`)).join('');
    out.push(`<w:p>${p.length ? `<w:pPr>${p.join('')}</w:pPr>` : ''}${inner}</w:p>`);
    runs = [];
    lastSpace = true;
  };

  // ---- tables: rows of cells, each with its own paragraphs. A cell over several columns or rows is kept.
  const endCell = () => {
    const t = tables.at(-1);
    if (!t?.cell) return;
    endPara();
    if (t.cell.head) on.bold -= 1;
    t.cell.content = out;
    out = t.outer;
    t.cell = null;
  };
  const endRow = () => { endCell(); const t = tables.at(-1); if (t) t.row = null; };
  const startCell = (name, attrs) => {
    const t = tables.at(-1);
    if (!t) return;
    endCell();
    if (!t.row) { t.row = []; t.rows.push(t.row); }
    t.cell = { head: name === 'th', cols: count(attrs, 'colspan', 60), rows: count(attrs, 'rowspan', 500), content: [], lists: lists.splice(0) };
    t.row.push(t.cell);
    if (t.cell.head) on.bold = (on.bold || 0) + 1;
    out = [];
  };
  const endTable = () => {
    const t = tables.at(-1);
    if (!t) return;
    endRow();
    tables.pop();
    out = t.outer;
    lists.push(...t.lists);
    block = t.block;
    const xml = tableXml(t.rows);
    // Word needs a paragraph after a table (two tables in a row would join up).
    if (xml) out.push(xml, '<w:p/>');
  };

  for (const m of String(html || '').matchAll(TOKEN)) {
    const [text, skipped, close, rawName, attrs] = m;
    if (skipped || text.startsWith('<!')) continue;
    if (!rawName) { if (!tables.at(-1) || tables.at(-1).cell || text.trim()) addText(text); continue; }
    const name = rawName.toLowerCase();
    const closing = close === '/';
    if (INLINE[name]) { const k = INLINE[name]; on[k] = Math.max(0, (on[k] || 0) + (closing ? -1 : 1)); continue; }
    if (name === 'a') {
      link = 0;
      const href = closing ? '' : attr(attrs, 'href').trim();
      if (/^(https?:\/\/|mailto:)[^\s]+$/i.test(href)) { links.push(href); link = links.length; }
      continue;
    }
    if (name === 'br') { push('<w:br/>'); lastSpace = true; continue; }
    if (name === 'hr') { endPara(); out.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="A6A6A6"/></w:pBdr></w:pPr></w:p>'); continue; }
    if (/^h[1-6]$/.test(name)) { endPara(); block.style = closing ? '' : `Heading${name[1]}`; continue; }
    if (name === 'pre') { endPara(); block.pre = closing ? 0 : 1; continue; }
    if (name === 'blockquote') { endPara(); block.quote = Math.max(0, block.quote + (closing ? -1 : 1)); continue; }
    if (name === 'ul' || name === 'ol') {
      endPara();
      if (closing) { lists.pop(); itemStart = false; continue; }
      let num = 1;                     // the bullet list
      if (name === 'ol') { orderedLists.push(count(attrs, 'start', 9999)); num = orderedLists.length + 1; }
      lists.push({ num, level: Math.min(lists.length, MAX_LIST_LEVEL) });
      continue;
    }
    if (name === 'li') { endPara(); if (!lists.length && !closing) lists.push({ num: 1, level: 0 }); itemStart = !closing; continue; }
    if (name === 'table') {
      endPara();
      if (closing) { endTable(); continue; }
      tables.push({ rows: [], row: null, cell: null, outer: out, lists: lists.splice(0), block });
      block = { style: '', quote: 0, pre: 0 };
      continue;
    }
    if (name === 'tr') { const t = tables.at(-1); if (t) { endRow(); if (!closing) { t.row = []; t.rows.push(t.row); } } continue; }
    if (name === 'td' || name === 'th') { if (closing) endCell(); else startCell(name, attrs); continue; }
    if (BLOCKS.has(name)) endPara();
  }
  endPara();
  while (tables.length) endTable();
  return { body: out.join(''), links, orderedLists };
}

/** A table's XML from its rows of cells ({ head, cols, rows, content }), or '' for an empty one. */
function tableXml(rows) {
  const used = rows.filter((r) => r.length);
  if (!used.length) return '';
  const down = [];                     // columns still covered by a cell from a row above: { left, cols }
  const lines = [];
  let width = 1;
  for (const row of used) {
    const cells = [];
    let col = 0;
    const covered = () => {
      while (down[col]?.left > 0) {
        const d = down[col];
        d.left -= 1;
        cells.push({ cols: d.cols, merge: '<w:vMerge/>', content: [] });
        col += d.cols;
      }
    };
    for (const c of row) {
      covered();
      if (c.rows > 1) down[col] = { left: c.rows - 1, cols: c.cols };
      cells.push({ ...c, merge: c.rows > 1 ? '<w:vMerge w:val="restart"/>' : '' });
      col += c.cols;
    }
    covered();
    width = Math.max(width, col);
    lines.push({ cells, col, head: row.every((c) => c.head) });
  }
  const one = Math.floor(PAGE_WIDTH / width);
  const cellXml = (c) => {
    // The last thing in a cell must be a paragraph.
    const content = c.content.join('');
    return `<w:tc><w:tcPr><w:tcW w:w="${one * c.cols}" w:type="dxa"/>${c.cols > 1 ? `<w:gridSpan w:val="${c.cols}"/>` : ''}${c.merge}`
      + `${c.head ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>' : ''}</w:tcPr>${content || '<w:p/>'}</w:tc>`;
  };
  const rowXml = (r) => {
    const fill = r.col < width ? [{ cols: width - r.col, merge: '', content: [] }] : [];
    return `<w:tr>${r.head ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${[...r.cells, ...fill].map(cellXml).join('')}</w:tr>`;
  };
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="${one * width}" w:type="dxa"/></w:tblPr><w:tblGrid>${`<w:gridCol w:w="${one}"/>`.repeat(width)}</w:tblGrid>${lines.map(rowXml).join('')}</w:tbl>`;
}

const heading = (n, size) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>`
  + `<w:pPr><w:keepNext/><w:spacing w:before="${n === 1 ? 360 : 240}" w:after="80"/><w:outlineLvl w:val="${n - 1}"/></w:pPr><w:rPr><w:b/><w:color w:val="1F3864"/><w:sz w:val="${size}"/></w:rPr></w:style>`;
const STYLES = `${HEAD}<w:styles ${W_NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault>`
  + '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
  + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
  + '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/></w:style>'
  + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
  + [36, 28, 25, 23, 22, 22].map((s, i) => heading(i + 1, s)).join('')
  + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style>'
  + '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="567" w:right="567"/></w:pPr><w:rPr><w:i/><w:color w:val="404040"/></w:rPr></w:style>'
  + '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>'
  + `<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:pPr><w:spacing w:before="40" w:after="40"/></w:pPr><w:tblPr><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`).join('')}</w:tblBorders></w:tblPr></w:style>`
  + '</w:styles>';

function numberingXml(orderedLists) {
  const level = (i, fmt, text) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
  const nine = [...Array(MAX_LIST_LEVEL + 1).keys()];
  const bullets = nine.map((i) => level(i, 'bullet', ['•', '◦', '▪'][i % 3])).join('');
  const numbers = nine.map((i) => level(i, ['decimal', 'lowerLetter', 'lowerRoman'][i % 3], `%${i + 1}.`)).join('');
  // Every numbered list starts again from its own first number, at whatever depth it sits.
  const nums = orderedLists.map((start, k) => `<w:num w:numId="${k + 2}"><w:abstractNumId w:val="1"/>${nine.map((i) => `<w:lvlOverride w:ilvl="${i}"><w:startOverride w:val="${start}"/></w:lvlOverride>`).join('')}</w:num>`).join('');
  return `${HEAD}<w:numbering ${W_NS}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${bullets}</w:abstractNum>`
    + `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${numbers}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${nums}</w:numbering>`;
}

/** The page as a Word file (a Buffer). */
export async function htmlToDocx(html, { title = 'Document' } = {}) {
  const { body, links, orderedLists } = pageToWord(html);
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const PKG = 'http://schemas.openxmlformats.org/package/2006';
  const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
    + `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${TYPE}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${TYPE}.numbering+xml"/>`
    + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>');
  zip.file('_rels/.rels', `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="doc" Type="${REL}/officeDocument" Target="word/document.xml"/>`
    + `<Relationship Id="core" Type="${PKG}/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  zip.file('docProps/core.xml', `${HEAD}<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xmlText(title)}</dc:title></cp:coreProperties>`);
  zip.file('word/_rels/document.xml.rels', `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="styles" Type="${REL}/styles" Target="styles.xml"/><Relationship Id="numbering" Type="${REL}/numbering" Target="numbering.xml"/>`
    + `${links.map((u, i) => `<Relationship Id="link${i + 1}" Type="${REL}/hyperlink" Target="${xmlText(u)}" TargetMode="External"/>`).join('')}</Relationships>`);
  zip.file('word/styles.xml', STYLES);
  zip.file('word/numbering.xml', numberingXml(orderedLists));
  zip.file('word/document.xml', `${HEAD}<w:document ${W_NS}><w:body>${body || '<w:p/>'}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
