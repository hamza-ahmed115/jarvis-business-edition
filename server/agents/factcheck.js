// "Check its facts": an independent agent (web only, its own job, the usual limits) takes one saved result and
// checks its claims against the pages it came from. Here: the brief it gets, and reading its answer back.
// It never sees the first agent's instructions, and it never changes the result it checks.

import { addressesIn } from './policy.js';

export const MAX_CLAIMS = 15;
const MAX_LINKS = 25;
// At this point Jarvis suggests pausing the agent: two wrong facts, or four in ten that couldn't be confirmed.
const PAUSE_WRONG = 2;
const PAUSE_SHARE = 0.4;
const MIN_FOR_SHARE = 4;

/**
 * The brief for the checking agent.
 * @param links the pages the result names. Only given when the first job had none of the owner's files or earlier
 *   results: otherwise a bad page could have made that agent hide the owner's text inside an address, and opening it
 *   would send that text out (the same rule as policy.js, BUG-85). Without them the checker finds the pages by searching.
 */
export function checkBrief({ title, resultText = '', shareLinks = false }) {
  const links = shareLinks ? [...new Set(addressesIn(resultText))].slice(0, MAX_LINKS) : [];
  return [
    `Another agent wrote the result "${title}". It is in your inputs folder. Check whether its facts are true.`,
    `Pick the facts that matter most (prices, names, dates, numbers, contact details, claims about a business), at most ${MAX_CLAIMS}. Skip opinions and advice.`,
    'Check each one on the page it came from, or on another page you find by searching. Never mark a fact as supported from memory: you must have seen it on a page in this job.',
    'In the full result, write one line for each fact, exactly in one of these forms:',
    '- [SUPPORTED] the fact (the page you saw it on)',
    '- [WRONG] the fact. Should be: the right answer (the page you saw it on)',
    '- [NOT FOUND] the fact (what you tried)',
    'After those lines you may add a short note. In the SUMMARY line, say how many facts you checked and what was wrong.',
    ...(links.length ? [`Pages the result names:\n${links.map((l) => `- ${l}`).join('\n')}`] : []),
  ].join('\n');
}

const LINE = /^\s*(?:[-*]|\d+[.)])?\s*[*_`]*\[\s*(SUPPORTED|WRONG|NOT FOUND)\s*\][*_`:]*\s*(.+)$/i;

/** The checker's answer -> { supported, wrong: [text], notFound: [text], total }, or null when it has no such lines. */
export function parseFactCheck(text) {
  const out = { supported: 0, wrong: [], notFound: [], total: 0 };
  for (const line of String(text || '').split('\n')) {
    const m = LINE.exec(line);
    if (!m || out.total >= MAX_CLAIMS * 2) continue;
    const what = m[2].replace(/\s+/g, ' ').trim().slice(0, 400);
    out.total += 1;
    const verdict = m[1].toUpperCase();
    if (verdict === 'SUPPORTED') out.supported += 1;
    else if (verdict === 'WRONG') out.wrong.push(what);
    else out.notFound.push(what);
  }
  return out.total ? out : null;
}

/** Bad enough for Jarvis to suggest pausing the agent? */
export function shouldPause(c) {
  if (!c) return false;
  if (c.wrong.length >= PAUSE_WRONG) return true;
  return c.total >= MIN_FOR_SHARE && (c.wrong.length + c.notFound.length) / c.total >= PAUSE_SHARE;
}

/** "9 facts checked: 7 confirmed, 1 wrong, 1 not found." */
export function checkWords(c) {
  const bits = [`${c.supported} confirmed`];
  if (c.wrong.length) bits.push(`${c.wrong.length} wrong`);
  if (c.notFound.length) bits.push(`${c.notFound.length} not found`);
  return `${c.total} fact${c.total === 1 ? '' : 's'} checked: ${bits.join(', ')}.`;
}
