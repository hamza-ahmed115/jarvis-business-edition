// Opening things on the Mac (server/mac-open.js): a web page, one of the owner's files or folders, an app,
// or a file shown in Finder. It changes nothing and sends nothing, so it needs no approval; Jarvis
// says what it opened itself, so it costs one trip to Claude. Not strict (Claude allows 20 strict
// tools), and last in the list so the cached start of the list stays the same.

import path from 'node:path';

const str = (v) => (typeof v === 'string' ? v : '');
const day = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const where = (p, home) => { const d = path.relative(home, path.dirname(p)); return d ? d.split(path.sep).join(' › ') : 'your home folder'; };
const opened = (line) => ({ result: `Opened. Jarvis said: "${line}" Add nothing.`, say: line, needsReply: false, events: [] });
const ask = (text) => ({ result: text, needsReply: true, events: [] });

export const openOnMacTool = {
  definition: {
    name: 'open_on_mac',
    description: 'Open something on the owner\'s Mac straight away: a web page (kind "website", target the address, e.g. "gmail.com"), '
      + 'one of the owner\'s files (kind "file", target words from its name, e.g. "pricing deck"), a folder (kind "folder", e.g. "Downloads" '
      + 'or words from its name), an app (kind "app", its name, e.g. "Notes"), or a file shown in Finder (kind "show_in_finder"). '
      + 'If several files match, the result lists them with their exact paths: ask the owner which in a few words (by folder or date), '
      + 'then call again with that exact path as the target. It only opens things; it can\'t click, type or change anything.',
    strict: false,
    input_schema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['website', 'file', 'folder', 'app', 'show_in_finder'] },
        target: { type: 'string', description: 'The address, name words, app name, or an exact path from an earlier result.' },
      },
      required: ['kind', 'target'],
      additionalProperties: false,
    },
  },
  needsApproval: false,
  async run(input, ctx) {
    const { opener } = ctx;
    const kind = str(input.kind);
    const target = str(input.target).trim().slice(0, 500);
    if (!opener) return ask('Opening things isn\'t available here.');
    const FAILED = `It didn't open: the ${opener.computer || 'Mac'} refused. Tell the owner in one short sentence and suggest they open it themselves.`;
    if (!target) return ask('Say what to open.');

    if (kind === 'website') {
      const out = await opener.website(target);
      if (out.why === 'bad-url') return ask('That isn\'t a web address Jarvis can open (only ordinary http or https pages). Ask the owner for the address.');
      if (!out.ok) return ask(FAILED);
      let host = target; try { host = new URL(/^https?:/i.test(target) ? target : `https://${target}`).hostname.replace(/^www\./, ''); } catch { /* keep as said */ }
      return opened(`Opening ${host}.`);
    }

    if (kind === 'app') {
      const app = await opener.findApp(target);     // on Windows: { name, id }, from the Start menu
      if (!app) return ask(`No app called "${target}" is installed in the owner's ${opener.computer ? 'Start menu' : 'Applications folder'}. Tell the owner briefly.`);
      const out = await opener.app(app);
      return out.ok ? opened(`Opening ${app.name || path.basename(app, '.app')}.`) : ask(FAILED);
    }

    if (kind === 'file' || kind === 'folder' || kind === 'show_in_finder') {
      const reveal = kind === 'show_in_finder';
      const label = (p) => path.basename(p);
      // An exact path from an earlier list, or a well-known folder ("Downloads").
      let chosen = path.isAbsolute(target) ? target : null;
      if (!chosen && kind === 'folder') chosen = opener.place ? opener.place(target) : placeOf(target, opener.home);
      if (!chosen) {
        const found = await opener.find(target, kind === 'folder' ? 'folder' : 'file');
        const exact = found.filter((f) => path.parse(f.path).name.toLowerCase() === target.toLowerCase() || path.basename(f.path).toLowerCase() === target.toLowerCase());
        if (found.length === 1 || exact.length === 1) chosen = (exact[0] || found[0]).path;
        else if (found.length > 1) {
          return ask(`Several ${kind === 'folder' ? 'folders' : 'files'} match. Ask the owner which one in a few words, by folder or date, without reading paths aloud:\n`
            + found.map((f, i) => `${i + 1}. ${label(f.path)}, in ${where(f.path, opener.home)}, changed ${day(f.modified)}: ${f.path}`).join('\n'));
        } else {
          // Not on the owner's Mac by that name: one of the files the owner added to Jarvis, if its name matches.
          const added = ctx.files?.list().find((f) => f.name.toLowerCase().includes(target.toLowerCase()));
          const copy = added && ctx.files.originalPath?.(added.id);
          if (copy && kind !== 'folder') {
            const out = await opener.path(copy, { reveal });
            return out.ok ? opened(`Opening ${added.name}, the copy you added to Jarvis.`) : ask(FAILED);
          }
          return ask(`Nothing in the owner's home folder has a name like "${target}". Ask the owner for another word from the name, or where it is.`);
        }
      }
      const out = await opener.path(chosen, { reveal });
      if (out.why === 'not-allowed') return ask('That can\'t be opened by Jarvis: only documents, pictures, audio, video and folders in the owner\'s home folder, never apps, scripts or installers. Tell the owner briefly.');
      if (!out.ok) return ask(FAILED);
      return opened(reveal ? `Showing ${label(chosen)} in ${opener.filesApp || 'Finder'}.` : `Opening ${label(chosen)}.`);
    }
    return ask('Say whether to open a website, file, folder or app.');
  },
};

function placeOf(word, home) {
  const k = String(word).toLowerCase().replace(/^(my|the)\s+/, '').replace(/\s+folder$/, '').trim();
  const places = { desktop: 'Desktop', downloads: 'Downloads', documents: 'Documents', pictures: 'Pictures', movies: 'Movies', music: 'Music', home: '' };
  return k in places ? path.join(home, places[k]) : null;
}

export const MAC_TOOLS = [openOnMacTool];
