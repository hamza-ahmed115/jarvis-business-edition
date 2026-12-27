// Wording for the memory notes in the conversation window (design-notes.md, Memory wording;
// conversation-states.html 6). Plain functions so they can be tested in Node.

import { forThisComputer } from './windows-words.js';

const noStop = (s) => String(s || '').trim().replace(/[.]+$/, '');

/**
 * What changed, for "(was …)": the old fact without the words it shares with the new one at
 * the start. "You live in Manchester." -> "Manchester" when the new fact is "You live in Leeds."
 */
export function wasPart(newText, oldText) {
  const a = noStop(newText).split(/\s+/);
  const b = noStop(oldText).split(/\s+/);
  let i = 0;
  while (i < a.length - 1 && i < b.length - 1 && a[i].toLowerCase() === b[i].toLowerCase()) i++;
  return b.slice(i).join(' ') || noStop(oldText);
}

/** The note's words for a memory event from a reply. */
export function memoryNoteText(ev) {
  if (ev.kind === 'saved') return `Saved to memory: ${noStop(ev.text)}`;
  if (ev.kind === 'updated') return `Updated memory: ${noStop(ev.text)} (was ${wasPart(ev.text, ev.was)})`;
  if (ev.kind === 'undone') return 'Not saved';
  if (ev.kind === 'failed') return forThisComputer('I couldn’t save that to memory. Your Mac may be low on space.');
  return '';
}

/** "Tuesday 10 November" for source lines and the Memory page. */
export function dayLabel(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

/** The line under an answer that came from a past conversation (memory.html 12). */
export function sourceText(src) {
  return `From: ${src.title} · ${dayLabel(src.startedAt)}`;
}

/** "I’ll also remove it from 2 past conversations where it came up." (memory.html 10) */
export function forgetAlsoText(n) {
  if (!n) return '';
  return `I’ll also remove it from ${n} past conversation${n === 1 ? '' : 's'} where it came up.`;
}

// The facts file exists but can't be opened (for example its permissions changed): saving stops
// so it is never written over. Plain, with no promised fix (Step 2 fix round 2).
export const BLOCKED_MEMORY_TEXT = 'I couldn’t open my memory file, so I’m not saving anything new to it for now, to keep it safe. Nothing was deleted. The file is in the jarvis folder, under data → memory → facts.json.';

// ---------------------------------------------------------------- Files tab wording
export const FILE_ACCEPT = '.pdf,.docx,.pptx,.xlsx,.csv,.tsv,.txt,.md';
export const MAX_FILE_MB = 30;

/** Why a file couldn't be added, in plain words. `advice` comes from the server for formats it can't read. */
export function fileProblemText(name, kind, advice = '') {
  const n = `“${name}”`;
  switch (kind) {
    case 'too-big': return `${n} is over ${MAX_FILE_MB} MB, too big to add. Split it into smaller files, or save just the pages you need.`;
    case 'too-many': return `${n} wasn’t added: you have 200 files, the most Jarvis keeps. Remove some you no longer need first.`;
    case 'unsupported': return `${n} wasn’t added. ${advice || 'Jarvis can read PDF, Word, PowerPoint, Excel, CSV and text files.'}`;
    case 'locked': return `${n} has a password, so Jarvis can’t read it. Save a copy without the password, then add that.`;
    case 'scanned': return `${n} is a scan (pictures of pages), so it has no text Jarvis can read. Add a version with real text, or one made with a scanner app’s “recognise text” option.`;
    case 'empty': return `${n} has no text in it, so there’s nothing for Jarvis to read.`;
    case 'save': return forThisComputer(`${n} couldn’t be saved. Your Mac may be low on space.`);
    case 'server-down': return `${n} wasn’t added: Jarvis isn’t running. Start Jarvis again, then try.`;
    default: return `${n} couldn’t be read. It may be damaged; try opening it and saving it again.`;
  }
}

const sizeText = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
/** The line under a file's name: "PDF · 12 pages · 2.1 MB · added today", plus any warning. */
export function fileMetaText(f, now = new Date()) {
  const added = new Date(f.addedAt);
  const day = added.toDateString() === now.toDateString() ? 'added today' : `added ${added.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
  const size = f.pages ? `${f.pages} page${f.pages === 1 ? '' : 's'}` : null;
  return [f.kind, size, sizeText(f.size), day].filter(Boolean).join(' · ');
}
export function fileWarningText(f) {
  if (f.warning === 'some-scanned') return 'Some pages are scans with no text: Jarvis can only read the others.';
  if (f.warning === 'cut') return 'Very long: Jarvis reads the first part of it only. Split it to cover the rest.';
  return '';
}
