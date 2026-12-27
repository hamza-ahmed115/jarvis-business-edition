// The Activity record (AC-35, docs/wireframes/activity.html): every action Jarvis proposed, how
// The owner answered and what happened. The owner's own record, stored only on this computer under
// business-data/activity/ (one file a day, like past conversations; never under business-data/logs/).
//
// Append-only: each change to an action adds one line with the whole action as it now stands,
// and the latest line for an id is the one shown. Nothing here edits or deletes a line, so the
// record stays trustworthy. "Delete all memory" doesn't touch it.
//
// Without a root (the tests), everything stays in working memory.

import fs from 'node:fs';
import path from 'node:path';

const pad = (n) => String(n).padStart(2, '0');
/** "14:32" */
export const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// The words for each kind of action (design-notes.md "Approval cards", approval.html). Shared by
// the cards (server/approvals.js) and the Activity rows below.
export const KINDS = {
  email: {
    title: 'Send this email?', approve: 'Approve & send', say: 'Or say “yes, send it”', running: 'Sending…', done: 'Sent',
    not: 'Not sent', nothing: 'nothing was sent', retry: 'Try sending again', ask: 'Send it, or not?', no: 'OK, I won’t send it.', service: 'Gmail',
  },
  'event-add': {
    title: 'Add this to your calendar?', approve: 'Approve & add', say: 'Or say “yes”', running: 'Adding…', done: 'Added',
    not: 'Not added', nothing: 'nothing was added', retry: 'Try adding again', ask: 'Add it, or not?', no: 'OK, I won’t add it.', service: 'Google Calendar',
  },
  'event-move': {
    title: 'Move this event?', approve: 'Approve & move', say: 'Or say “yes”', running: 'Moving…', done: 'Moved',
    not: 'Not moved', nothing: 'nothing was changed', retry: 'Try moving again', ask: 'Move it, or not?', no: 'OK, I won’t move it.', service: 'Google Calendar',
  },
  'event-remove': {
    title: 'Remove this event from your calendar?', approve: 'Approve & remove', say: 'Or say “yes, remove it”', running: 'Removing…', done: 'Removed',
    not: 'Not removed', nothing: 'nothing was removed', retry: 'Try removing again', ask: 'Remove it, or not?', no: 'OK, I won’t remove it.', service: 'Google Calendar',
  },
  // Business Edition (Feature 7): a quote saved as a new Google Doc.
  'drive-save': {
    title: 'Save this quote to Google Drive?', approve: 'Approve & save', say: 'Or say “yes, save it”', running: 'Saving…', done: 'Saved',
    not: 'Not saved', nothing: 'nothing was saved', retry: 'Try saving again', ask: 'Save it, or not?', no: 'OK, I won’t save it.', service: 'Google Drive',
  },
};

/** The Mac's local day, YYYY-MM-DD. */
export const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;

export function createActivity({ root = null, logs = null } = {}) {
  const lines = [];   // used when there is no root
  const dir = root ? path.join(root, 'activity') : null;

  /** Add the action as it stands now. Never throws: a full disk must not stop an answer. */
  function record(entry) {
    const line = JSON.stringify(entry);
    if (!dir) { lines.push(line); return; }
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      // The day the action was proposed, so all of an action's lines are in one file.
      fs.appendFileSync(path.join(dir, `${localDay(entry.proposedAt)}.jsonl`), line + '\n', { mode: 0o600 });
    } catch (err) {
      logs?.error('activity', `could not write the activity record (${err.code || 'error'})`);
    }
  }

  function allLines() {
    if (!dir) return lines;
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => DAY_FILE.test(f)).sort(); } catch { return []; }
    const out = [];
    for (const f of files) {
      try { out.push(...fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean)); } catch { /* unreadable day: skip */ }
    }
    return out;
  }

  /** Every action, latest state of each, newest first. `since`: only those proposed from then. */
  function list({ since = 0 } = {}) {
    const byId = new Map();
    for (const l of allLines()) {
      try { const e = JSON.parse(l); if (e && e.id) byId.set(e.id, e); } catch { /* a cut-off line: skip */ }
    }
    return [...byId.values()].filter((e) => e.proposedAt >= since).sort((a, b) => b.proposedAt - a.proposedAt);
  }

  return { record, list };
}

// ---------------------------------------------------------------- one row in plain words (activity.html)

const TAGS = { done: 'Done', cancelled: 'Cancelled', replaced: 'Replaced', failed: 'Didn’t work', unknown: 'Not sure', waiting: 'Waiting', running: 'Working' };
const FAILED_SHORT = {
  'google-login': 'Google login had expired, so', 'google-permission': 'Google hadn’t given permission, so',
  'google-missing': 'Google couldn’t be reached from this computer, so', error: 'Google couldn’t be reached, so',
};

// A screen task's row: what the owner asked, how it ended, the steps and any approvals.
const SCREEN_TAGS = { done: 'Done', stopped: 'Stopped', cancelled: 'Cancelled', failed: 'Didn’t work' };
const SCREEN_ANSWERS = { approve: 'you approved', cancel: 'you cancelled', timeout: 'no answer', stopped: 'stopped' };
// How the owner answered Jarvis's spoken question (never the owner's words: only the classification is kept).
const SCREEN_HOW = { voice: ' (said)', typed: ' (typed)' };
function screenRow(e) {
  const steps = `${e.steps || 0} step${e.steps === 1 ? '' : 's'}`;
  const asked = (e.confirms || []).map((c) => `asked at ${hhmm(c.at)} to “${c.step}”: ${SCREEN_ANSWERS[c.answer] || c.answer}${SCREEN_HOW[c.how] || ''}`);
  return { title: `Screen task · “${e.facts?.task || ''}”`, how: [e.line, steps, ...asked].filter(Boolean).join(' · '), tag: SCREEN_TAGS[e.state] || 'Didn’t work' };
}

// "42¢" or "$1.37": one part of a website job's cost.
const centsOrDollars = (d) => (d < 1 ? `${Math.round(d * 100)}¢` : `$${d.toFixed(2)}`);
/** " (planning 1¢, lead 30¢, team 8¢)" when the job's cost was split (jobs since 2026-12-20). */
function costParts(c) {
  if (!c || typeof c !== 'object') return '';
  const parts = [['planning', c.plan], ['lead', c.lead], ['team', c.team]].filter(([, d]) => typeof d === 'number' && d >= 0.005);
  return parts.length ? ` (${parts.map(([k, d]) => `${k} ${centsOrDollars(d)}`).join(', ')})` : '';
}

// A website job's row: the site and the request, the team, the cost, how many files changed and how it
// ended (server/sites/jobs.js). Never any code.
const SITE_TAGS = { kept: 'Kept', discarded: 'Not kept', unchanged: 'No changes', stopped: 'Stopped', failed: 'Didn’t work' };
function siteRow(e) {
  const team = (e.roles || []).length ? `team: ${e.roles.join(', ')}` : '';
  const files = e.filesChanged ? `${e.filesChanged} file${e.filesChanged === 1 ? '' : 's'} changed` : '';
  const cost = typeof e.dollars === 'number' ? `about $${e.dollars.toFixed(2)}${costParts(e.cost)}` : '';
  const answer = e.answer ? `${SCREEN_ANSWERS[e.answer] || e.answer}${SCREEN_HOW[e.how] || ''}` : '';
  return { title: `Website job · ${e.facts?.site || ''} · “${e.facts?.request || ''}”`, how: [e.line, team, files, cost, answer].filter(Boolean).join(' · '), tag: SITE_TAGS[e.state] || 'Didn’t work' };
}

// A website check's row (server/sites/check.js): the site, how many pages and things found, the cost.
// Never the list itself.
const CHECK_TAGS = { done: 'Checked', stopped: 'Stopped', failed: 'Didn’t work' };
function siteCheckRow(e) {
  const cost = typeof e.dollars === 'number' ? `about $${e.dollars.toFixed(2)}` : '';
  return { title: `Website check · ${e.facts?.site || ''}`, how: [e.line, cost].filter(Boolean).join(' · '), tag: CHECK_TAGS[e.state] || 'Didn’t work' };
}

// An agent job's row (server/agents/jobs.js): its role and one-line job, how it ended, searches and cost.
// Never the brief or the result itself (that is in the job's folder).
const AGENT_TAGS = { done: 'Done', stopped: 'Stopped', failed: 'Didn’t work', running: 'Working' };
function agentRow(e) {
  const searches = e.searches ? `${e.searches} web search${e.searches === 1 ? '' : 'es'}` : '';
  const cost = typeof e.dollars === 'number' ? `about $${e.dollars.toFixed(2)}` : '';
  const team = e.parts ? `a lead and ${e.parts} team members` : '';
  return { title: `Agent · ${e.facts?.role || ''} · “${e.facts?.job || ''}”`, how: [e.state === 'running' ? 'Working on it' : e.line, team, searches, cost].filter(Boolean).join(' · '), tag: AGENT_TAGS[e.state] || 'Didn’t work' };
}

/** One Activity row in plain words: { title, how, tag }. */
export function activityRow(e) {
  if (e.kind === 'agent') return agentRow(e);
  if (e.kind === 'team') return { title: `${e.facts?.auto ? 'Autopilot' : 'Your agents'} · ${e.facts?.agent || e.facts?.auto || ''}`, how: e.line || '', tag: e.state === 'cancelled' ? 'Not changed' : 'Done' };
  if (e.kind === 'screen') return screenRow(e);
  if (e.kind === 'site') return siteRow(e);
  if (e.kind === 'site-check') return siteCheckRow(e);
  const f = e.facts || {};
  const done = e.state === 'done';
  const title = e.kind === 'email'
    ? `${done ? (e.mode === 'draft' ? 'Saved draft to' : 'Sent email to') : 'Email to'} ${f.who} · “${f.subject}”`
    : e.kind === 'event-add' ? `${done ? 'Added event' : 'Add event'} · ${f.title}, ${f.when}`
      : e.kind === 'event-move' ? `${done ? 'Moved event' : 'Move event'} · ${f.title} to ${f.newShort}`
        : e.kind === 'drive-save' ? `${done ? 'Saved quote to Google Drive' : 'Save quote to Google Drive'} · ${f.title}`
        : `${done ? 'Removed event' : 'Remove event'} · ${f.title}, ${f.when}`;
  const k = KINDS[e.kind];
  const nothing = e.kind === 'email' && e.mode === 'draft' ? 'nothing was saved' : k.nothing;
  const ap = e.approvals?.at(-1);
  const approved = ap ? `Approved by you at ${hhmm(ap.at)} · ${ap.by === 'said' ? `you said “${ap.words}”` : `you clicked ${ap.button}`}` : '';
  let how;
  switch (e.state) {
    case 'done': {
      const guests = f.guests?.length ? f.guests.join(' and ') : '';
      const sent = guests ? (e.kind === 'event-add' ? ` · invitation sent to ${guests}` : e.kind === 'event-move' ? ` · update sent to ${guests}` : e.kind === 'event-remove' ? ` · cancellation sent to ${guests}` : '') : '';
      how = `${approved}${sent}${e.result?.afterAll ? ' · checked: it went through' : ''}`;
      break;
    }
    case 'failed': how = `${approved} · ${FAILED_SHORT[e.failure] || FAILED_SHORT.error} ${nothing}`; break;
    case 'unknown': how = `${approved} · couldn’t tell whether it went through, so Jarvis didn’t try again`; break;
    case 'cancelled': {
      const c = e.cancel || {};
      if (c.reason === 'timeout') how = `No answer for 5 minutes · ${nothing}`;
      else if (c.reason === 'held') how = `${approved} · ${nothing}: ${c.text}`;
      else if (c.reason === 'moved-on') how = `No clear yes at ${hhmm(c.at)} · ${nothing}`;
      else if (c.reason === 'interrupted') how = `Cancelled: interrupted at ${hhmm(c.at)}, before the card was shown · ${nothing}`;
      else if (c.by === 'said') how = `You said “${c.words}” at ${hhmm(c.at)} · ${nothing}`;
      else how = `You clicked Cancel at ${hhmm(c.at)} · ${nothing}`;
      break;
    }
    case 'replaced': how = `Replaced by an updated version at ${hhmm(e.replacedAt)} · ${nothing}`; break;
    case 'running': how = `${approved} · working on it`; break;
    default: how = 'Waiting for your approval';
  }
  return { title, how, tag: TAGS[e.state] || e.state };
}
