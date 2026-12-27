// What the HUD panels show (GET /api/hud): kinds of action, counts, times, status words and amounts.
// Never free text: no names, subjects, search words, reminder text, memory or anything the owner said.
// Every string in the view is one of the fixed words below (tested in tests/hud-data.test.js); the
// window turns them into wording (public/js/hud-data.js).
//
// Calendar event names and email senders come separately, from POST /api/hud/calendar (createHeadlines
// below, plan C), which has its own rules.

import path from 'node:path';
import fs from 'node:fs';
import { localDay } from './activity.js';
import { writeJsonFile } from './reminders.js';
import { IMPORTANT_QUERY, IMPORTANT_MAX, header, senderName, oneLine } from './tools/google.js';

// A tool call's kind of action. Tools not listed (cards, screen tasks, website jobs, agents) show up
// through the Activity record instead, with how they ended, so they aren't counted twice.
export const TOOL_KINDS = Object.freeze({
  calendar_events: 'calendar', free_time: 'calendar',
  important_email: 'email-check', search_email: 'email-search', read_email: 'email-read',
  remember: 'memory-save', update_memory: 'memory-save', undo_last_save: 'memory-undo', forget: 'memory-forget',
  search_past_conversations: 'past-chats',
  set_reminder: 'reminder-set', change_reminder: 'reminder-change', cancel_reminder: 'reminder-cancel', list_reminders: 'reminders-list',
  search_files: 'files', file_contents: 'files', read_file_part: 'files',
  open_on_mac: 'opened',
});

// An Activity record entry's kind and how it ended -> one fixed key.
const APPROVAL_END = { cancelled: 'cancelled', replaced: 'cancelled', failed: 'failed', unknown: 'unsure', waiting: 'waiting' };
const JOB_END = {
  screen: { done: 'screen-done', stopped: 'screen-stopped', cancelled: 'screen-stopped', failed: 'screen-failed' },
  site: { kept: 'site-kept', discarded: 'site-discarded', unchanged: 'site-unchanged', stopped: 'site-stopped', failed: 'site-failed' },
  'site-check': { done: 'check-done', stopped: 'check-stopped', failed: 'check-failed' },
  agent: { done: 'agent-done', running: 'agent-running', stopped: 'agent-stopped', failed: 'agent-failed' },
};
export const JOB_KINDS = Object.freeze(Object.keys(JOB_END));

/** The fixed key for one Activity entry, or null when it has nothing to show (e.g. still sending). */
export function activityKind(e) {
  if (!e || typeof e !== 'object') return null;
  if (JOB_END[e.kind]) return JOB_END[e.kind][e.state] || null;
  const area = e.kind === 'email' ? 'email' : String(e.kind || '').startsWith('event-') ? 'event' : null;
  if (!area) return null;
  if (e.state === 'done') {
    if (area === 'email') return e.mode === 'draft' ? 'email-draft' : 'email-sent';
    return { 'event-add': 'event-added', 'event-move': 'event-moved', 'event-remove': 'event-removed' }[e.kind] || null;
  }
  return APPROVAL_END[e.state] ? `${area}-${APPROVAL_END[e.state]}` : null;
}

/** When an Activity entry last changed: its end, its last answer, or when it was proposed. */
function entryTime(e) {
  const t = [e.endedAt, e.approvals?.at?.(-1)?.at, e.cancel?.at, e.proposedAt].find((x) => typeof x === 'number' && Number.isFinite(x));
  return t ?? 0;
}

const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const endOfDay = (ms) => { const d = new Date(ms); d.setHours(24, 0, 0, 0); return d.getTime(); };
const num = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);
const round2 = (n) => Math.round(n * 100) / 100;

/** Tool kinds used since the server started (working memory only; times and kinds, nothing else). */
export function createHudFeed({ now = Date.now, max = 40 } = {}) {
  const items = [];
  return {
    noteTool(name) {
      const kind = TOOL_KINDS[name];
      if (!kind) return;
      items.push({ at: now(), kind });
      if (items.length > max) items.splice(0, items.length - max);
    },
    recent: () => items.slice(),
  };
}

/**
 * Today's spend: the month's total now, less the total when the day began. The day's starting total is
 * kept in business-data/hud-day.json so a restart doesn't zero it. Spend only happens through this server, so
 * taking the starting total at the first look of a new day is close enough.
 */
export function createDaySpend({ root = null, logs = null } = {}) {
  const file = root ? path.join(root, 'hud-day.json') : null;
  let mark = null;
  try { if (file) mark = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet, or unreadable: start today afresh */ }
  return {
    today(total, now) {
      const day = localDay(now);
      if (!mark || mark.day !== day || typeof mark.start !== 'number' || mark.start > total) {
        mark = { day, start: total };
        writeJsonFile(root, file, mark, logs, 'hud');
      }
      return round2(Math.max(0, total - mark.start));
    },
  };
}

const FEED_MAX = 8;          // lines in the Activity panel
const DIAL_AHEAD_MS = 12 * 60 * 60 * 1000;

/**
 * The HUD view. Inputs are the stores' own lists; only kinds, counts, times and amounts come out.
 * @param tools        createHudFeed().recent()
 * @param activity     activity.list() (newest first)
 * @param reminders    reminders.all()
 * @param facts        number of saved facts   @param files  number of added files
 * @param google       alerts.calendarState
 * @param spendToday   dollars spent today
 */
export function hudView({ now, tools = [], activity = [], reminders = [], facts = 0, files = 0, google = 'unknown', spendToday = 0 }) {
  const dayStart = startOfDay(now), dayEnd = endOfDay(now);

  // Activity: today's tool kinds and Activity record endings, oldest first, the last few.
  const lines = [
    ...tools.filter((t) => t.at >= dayStart && t.at <= now).map((t) => ({ at: t.at, kind: t.kind })),
    ...activity.map((e) => ({ at: entryTime(e), kind: activityKind(e) })).filter((l) => l.kind && l.at >= dayStart && l.at <= now),
  ].sort((a, b) => a.at - b.at).slice(-FEED_MAX);

  // The last screen task, website job, website check or agent job: kind, how it ended, cost and minutes.
  const job = activity.filter((e) => JOB_KINDS.includes(e.kind)).sort((a, b) => entryTime(b) - entryTime(a))[0];
  const lastJob = job && activityKind(job) ? {
    kind: job.kind, result: activityKind(job), at: entryTime(job),
    dollars: num(job.dollars) === null ? null : round2(job.dollars),
    minutes: num(job.endedAt) !== null && num(job.proposedAt) !== null ? Math.max(0, Math.round((job.endedAt - job.proposedAt) / 60000)) : null,
  } : null;

  // Reminders: open ones from the start of today to 12 hours ahead (times only), how many are on screen
  // now, and how many of today's were dealt with.
  const open = reminders.filter((r) => ['pending', 'snoozed', 'showing'].includes(r.state) && typeof r.dueAt === 'number');
  const times = open.map((r) => r.dueAt).filter((t) => t >= dayStart && t < Math.max(dayEnd, now + DIAL_AHEAD_MS)).sort((a, b) => a - b);
  const today = reminders.filter((r) => typeof r.dueAt === 'number' && r.dueAt >= dayStart && r.dueAt < dayEnd && r.state !== 'deleted');

  return {
    at: now,
    activity: lines,
    lastJob,
    memory: { facts: Math.max(0, facts | 0), files: Math.max(0, files | 0) },
    reminders: {
      times,
      due: open.filter((r) => r.state === 'showing').length,
      doneToday: today.filter((r) => r.state === 'dismissed').length,
      totalToday: today.length,
    },
    google: ['ok', 'login', 'permission', 'error', 'unknown'].includes(google) ? google : 'unknown',
    spend: { today: round2(Math.max(0, num(spendToday) ?? 0)) },
  };
}

/** Every word the view may contain (the test checks the view against this list). */
export const HUD_WORDS = Object.freeze(new Set([
  ...Object.values(TOOL_KINDS), ...JOB_KINDS, ...Object.values(JOB_END).flatMap((m) => Object.values(m)),
  'email-sent', 'email-draft', 'event-added', 'event-moved', 'event-removed',
  ...['email', 'event'].flatMap((a) => Object.values(APPROVAL_END).map((v) => `${a}-${v}`)),
  'ok', 'login', 'permission', 'error', 'unknown',
]));

// ---------------------------------------------------------------- calendar and email headlines (plan C)
// POST /api/hud/calendar (docs/hud-headlines-plan.md): today's timed meetings (name, start, end) and the
// important-unread count with up to 3 sender names. Only those: never subjects, email text, places,
// guests or notes; they are dropped here, so they never reach the window. Kept in working memory only:
// never logged (kinds, counts and times only), saved to disk or sent to Claude.
//
// The calendar is the heads-ups' own read (server/alerts.js, every 5 minutes): no extra calendar call.
// Important unread is read through the read-only Google runner, at most every EMAIL_EVERY_MS, and only
// when the window asks (so only while it is open). With the "Show calendar and email on the main screen"
// setting off, no names are sent at all: counts only.


export const EMAIL_EVERY_MS = 10 * 60 * 1000;
export const SENDERS_MAX = 3;
export const TITLE_MAX = 80;
export const NAME_MAX = 40;
export const HEADLINE_STATES = Object.freeze(['ok', 'login', 'permission', 'error', 'unknown']);
const DAY_AHEAD_MS = 12 * 60 * 60 * 1000;   // the Day dial looks 11 hours ahead


/**
 * Up to 3 senders of unread important email, newest first, and how many there are. Asks Gmail for the
 * From header only, so subjects and text never even reach Jarvis's server for this.
 */
export async function readImportantSenders(google) {
  const list = await google.call('gmail users messages list', { userId: 'me', q: IMPORTANT_QUERY, maxResults: IMPORTANT_MAX });
  const ids = (Array.isArray(list?.messages) ? list.messages : []).map((m) => String(m?.id || '')).filter(Boolean).slice(0, IMPORTANT_MAX);
  const senders = [];
  for (const id of ids) {
    if (senders.length >= SENDERS_MAX) break;
    const msg = await google.call('gmail users messages get', { userId: 'me', id, format: 'metadata', metadataHeaders: ['From'], fields: 'id,payload/headers' });
    const name = cleanName(senderName(header(msg, 'From')));
    if (name && !senders.includes(name)) senders.push(name);
  }
  return { count: ids.length, more: Number(list?.resultSizeEstimate) > ids.length, senders };
}

/** A name for one line on the HUD: one line, short, no address part. */
function cleanName(s) {
  const one = oneLine(s, 200);
  // A bare address ("ali@example.com") shows as the part before the @.
  const name = /^[^\s@]+@[^\s@]+$/.test(one) ? one.split('@')[0] : one;
  return name.slice(0, NAME_MAX).trim();
}

const problemOf = (err) => (err?.kind === 'google-login' ? 'login' : err?.kind === 'google-permission' ? 'permission' : 'error');

/**
 * @param meetings      () => [{ title, start, end }]: the heads-ups' latest calendar read (alerts.js)
 * @param calendarState () => 'ok' | 'login' | 'permission' | 'error' | 'unknown'
 * @param google        the read-only Google runner (server/google.js createGoogle), or null
 * @param showNames     () => boolean: the "Show calendar and email on the main screen" setting
 * @param logs          kinds, counts and times only
 */
export function createHeadlines({ meetings, calendarState, google = null, showNames = () => true, now = Date.now, logs = null }) {
  let email = { at: -Infinity, count: null, more: false, senders: [], problem: null };
  let reading = null;

  async function refreshEmail() {
    const t = now();
    if (!google || t - email.at < EMAIL_EVERY_MS) return;
    if (reading) return reading;
    reading = (async () => {
      const started = Date.now();
      try {
        const out = await readImportantSenders(google);
        email = { at: t, count: out.count, more: out.more, senders: out.senders, problem: null };
        logs?.event?.({ type: 'hud-email', count: out.count, ms: Date.now() - started });
      } catch (err) {
        const problem = problemOf(err);
        // Signed out or no permission: forget what was read before, so nothing stale is shown.
        // Anything else (offline, Google slow): keep the last count until the next try.
        email = problem === 'error' ? { ...email, at: t, problem } : { at: t, count: null, more: false, senders: [], problem };
        logs?.event?.({ type: 'hud-email', failed: err?.kind || 'error', ms: Date.now() - started });
      } finally { reading = null; }
    })();
    return reading;
  }

  /** What the window gets. Names only when the setting allows; nothing at all while Google needs signing in. */
  async function view() {
    await refreshEmail();
    const t = now();
    const cal = calendarState();
    const state = [cal, email.problem].includes('login') ? 'login'
      : [cal, email.problem].includes('permission') ? 'permission'
        : cal === 'unknown' ? 'unknown' : cal === 'error' || email.problem === 'error' ? 'error' : 'ok';
    const names = !!showNames();
    if (state === 'login' || state === 'permission') return { state, names, events: [], unread: null, more: false, senders: [] };
    const from = startOfDay(t), to = Math.max(endOfDay(t), t + DAY_AHEAD_MS);
    const events = (meetings() || [])
      .filter((m) => Number.isFinite(m?.start) && Number.isFinite(m?.end) && m.end > from && m.start < to)
      .sort((a, b) => a.start - b.start)
      .map((m) => ({ start: m.start, end: m.end, busy: m.busy !== false, ...(names ? { title: oneLine(m.title || '', TITLE_MAX) || 'Event' } : {}) }));
    return { state, names, events, unread: email.count, more: email.more, senders: names ? email.senders.slice(0, SENDERS_MAX) : [] };
  }

  return { view, refreshEmail };
}
