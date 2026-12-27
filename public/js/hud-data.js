// The HUD panels' wording and numbers (docs/design/hud-panel-ideas.html, "my picks"). Pure functions,
// tested in Node (tests/hud-data.test.js); js/hud-info.js puts the results on the page.
//
// Everything here is worded in code from fixed keys, counts, times and amounts (server/hud.js), plus the
// calendar and email headlines (plan C): meeting names and sender names only, and only when Settings
// allows. Nothing the owner said, nothing from memory, no reminder text, email subjects or text.

import { forThisComputer } from './windows-words.js';

const pad = (n) => String(n).padStart(2, '0');
/** "14:32", the clock's own style. */
export const hhmm = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
/** "$0.18" */
export const money = (d) => `$${(Number.isFinite(d) ? Math.max(0, d) : 0).toFixed(2)}`;
/** "Sat 20 Dec" */
export const dateLine = (ms) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '');
/** "in 40 min", "in 2 h 5 m" */
export function inTime(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 1) return 'now';
  if (m < 60) return `in ${m} min`;
  return `in ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} m` : ''}`;
}

// ------------------------------------------------------------------ Activity (kinds of action only)

// [words, the green "after your OK" part (approvals) or ''].
export const ACTIVITY_WORDS = Object.freeze({
  calendar: ['Calendar read', ''],
  'email-check': ['Checked email', ''],
  'email-search': ['Searched email', ''],
  'email-read': ['Read an email', ''],
  'memory-save': ['Saved to memory', ''],
  'memory-undo': ['Undid a save', ''],
  'memory-forget': ['Asked to forget', ''],
  'past-chats': ['Looked in past chats', ''],
  'reminder-set': ['Reminder set', ''],
  'reminder-change': ['Reminder changed', ''],
  'reminder-cancel': ['Reminder removed', ''],
  'reminders-list': ['Reminders checked', ''],
  files: ['Read your files', ''],
  opened: [forThisComputer('Opened on your Mac'), ''],
  'email-sent': ['Email sent', 'after your OK'],
  'email-draft': ['Draft saved', 'after your OK'],
  'event-added': ['Event added', 'after your OK'],
  'event-moved': ['Event moved', 'after your OK'],
  'event-removed': ['Event removed', 'after your OK'],
  'email-cancelled': ['Email not sent', ''],
  'event-cancelled': ['Calendar change cancelled', ''],
  'email-failed': ['Email didn’t go', ''],
  'event-failed': ['Calendar change didn’t work', ''],
  'email-unsure': ['Email: not sure it went', ''],
  'event-unsure': ['Calendar: not sure it worked', ''],
  'email-waiting': ['Email waiting for your OK', ''],
  'event-waiting': ['Calendar change waiting for your OK', ''],
  'screen-done': ['Browser task done', ''],
  'screen-stopped': ['Browser task stopped', ''],
  'screen-failed': ['Browser task didn’t work', ''],
  'site-kept': ['Website job · kept', ''],
  'site-discarded': ['Website job · not kept', ''],
  'site-unchanged': ['Website job · no changes', ''],
  'site-stopped': ['Website job stopped', ''],
  'site-failed': ['Website job didn’t work', ''],
  'check-done': ['Website checked', ''],
  'check-stopped': ['Website check stopped', ''],
  'check-failed': ['Website check didn’t work', ''],
  'agent-done': ['Agent finished', ''],
  'agent-running': ['Agent working', ''],
  'agent-stopped': ['Agent stopped', ''],
  'agent-failed': ['Agent didn’t work', ''],
});

/** The Activity panel's lines, oldest first: { time, text, ok }. Unknown kinds are left out. */
export function feedLines(items = []) {
  return items.filter((i) => ACTIVITY_WORDS[i?.kind] && Number.isFinite(i.at))
    .map((i) => ({ time: hhmm(i.at), text: ACTIVITY_WORDS[i.kind][0], ok: ACTIVITY_WORDS[i.kind][1] }));
}

// ------------------------------------------------------------------ Last job (bottom left)

const JOB_NAMES = { screen: 'Browser task', site: 'Website job', 'site-check': 'Website check', agent: 'Agent job' };
const JOB_RESULTS = {
  'screen-done': 'Done', 'screen-stopped': 'Stopped', 'screen-failed': 'Didn’t work',
  'site-kept': 'Changes kept', 'site-discarded': 'Not kept', 'site-unchanged': 'No changes', 'site-stopped': 'Stopped', 'site-failed': 'Didn’t work',
  'check-done': 'Checked', 'check-stopped': 'Stopped', 'check-failed': 'Didn’t work',
  'agent-done': 'Done', 'agent-running': 'Working', 'agent-stopped': 'Stopped', 'agent-failed': 'Didn’t work',
};

/** { name, result, cost } for the last job, or the "none yet" lines. */
export function lastJobLines(job) {
  if (!job || !JOB_NAMES[job.kind]) return { name: 'None yet', result: '—', cost: '—' };
  const cost = [job.dollars != null ? money(job.dollars) : '', job.minutes != null ? `${job.minutes} min` : ''].filter(Boolean).join(' · ');
  return { name: JOB_NAMES[job.kind], result: JOB_RESULTS[job.result] || '—', cost: cost || '—' };
}

// ------------------------------------------------------------------ Today panel and the line under the clock

const endOfDay = (ms) => { const d = new Date(ms); d.setHours(24, 0, 0, 0); return d.getTime(); };
const atHour = (ms, h) => { const d = new Date(ms); d.setHours(h, 0, 0, 0); return d.getTime(); };
const BAR_MS = 2 * 60 * 60 * 1000;   // the bar fills over the last two hours before the next thing
// "Free time left" counts the working day Jarvis's free_time tool uses by default (09:00 to 18:00).
export const WORK_DAY = Object.freeze({ from: 9, to: 18 });
/** The words when Google is signed out or lacks permission (no headlines are shown then). */
export const SIGN_IN_WORDS = 'Google needs signing in';

const signedOut = (calendar) => calendar?.state === 'login' || calendar?.state === 'permission';
/** Today's meetings still to come or under way, in time order. */
const todaysEvents = (now, calendar) => (signedOut(calendar) ? [] : (calendar?.events || []))
  .filter((e) => Number.isFinite(e?.start) && e.start < endOfDay(now) && (e.end ?? e.start) > now)
  .sort((a, b) => a.start - b.start);
const eventName = (e, calendar) => (calendar?.names && typeof e?.title === 'string' && e.title ? e.title : '');

/** "2 h 10 m", "45 m", "none" */
export function duration(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (!m) return 'none';
  return m < 60 ? `${m} m` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} m` : ''}`;
}

/** Free time left in today's working day: from now (or 09:00) to 18:00, less busy meetings. */
export function freeLeft(now, events) {
  const from = Math.max(now, atHour(now, WORK_DAY.from)), to = atHour(now, WORK_DAY.to);
  if (from >= to) return 0;
  const busy = events.filter((e) => e.busy !== false && e.end > from && e.start < to)
    .map((e) => [Math.max(e.start, from), Math.min(e.end, to)]).sort((x, y) => x[0] - y[0]);
  let free = 0, cursor = from;
  for (const [s, f] of busy) { if (s > cursor) free += s - cursor; cursor = Math.max(cursor, f); }
  return free + Math.max(0, to - cursor);
}

/** "4 · Ali Khan, Sara" (names only when the setting allows; "15+" when there are more than fetched). */
export function unreadLine(calendar) {
  const n = `${calendar.unread}${calendar.more ? '+' : ''}`;
  const who = calendar.names && Array.isArray(calendar.senders) ? calendar.senders.filter((x) => typeof x === 'string' && x).slice(0, 3) : [];
  return who.length ? `${n} · ${who.join(', ')}` : n;
}

/**
 * The Today panel (and the Today page): the next meeting with a countdown, free time left, important
 * unread with up to 3 senders, reminders due, done today. `calendar` is the headlines feed (api.js
 * hudCalendarFeed): { state, names, events: [{ start, end, busy, title? }], unread, more, senders }.
 * While Google needs signing in, that is all it says about calendar and email: no old headlines.
 * @returns { left, rows: [{ label, value, bar?, warn?, long? }] }  long: which side may be cut short ('label' | 'value')
 */
export function todayPanel({ now, reminders = {}, calendar = {} }) {
  const end = endOfDay(now);
  const upcoming = (reminders.times || []).filter((t) => t < end && t >= now - 60000);
  const nextRem = upcoming.find((t) => t > now) ?? upcoming[0];
  const events = todaysEvents(now, calendar);
  const nextEvent = events.find((e) => e.start > now);
  const known = calendar?.state === 'ok' || calendar?.state === 'error';
  const rows = [];
  if (signedOut(calendar)) rows.push({ label: SIGN_IN_WORDS, value: '', warn: true });
  else if (nextEvent) {
    const name = eventName(nextEvent, calendar);
    rows.push({ label: name ? `Next · ${name}` : 'Next event', value: inTime(nextEvent.start - now), bar: fill(nextEvent.start - now), ...(name ? { long: 'label' } : {}) });
  } else if (known) rows.push({ label: 'Next event', value: 'none today' });
  if (known) rows.push({ label: 'Free time left', value: duration(freeLeft(now, (calendar.events || []).filter((e) => Number.isFinite(e?.start) && Number.isFinite(e?.end)))) });
  if (!signedOut(calendar) && Number.isFinite(calendar?.unread)) rows.push({ label: 'Important unread', value: unreadLine(calendar), long: 'value' });
  rows.push({ label: 'Reminders due', value: upcoming.length ? `${upcoming.length} · next ${hhmm(nextRem)}` : '0', ...(nextRem == null || nextEvent ? {} : { bar: fill(nextRem - now) }) });
  const total = reminders.totalToday || 0;
  rows.push({ label: 'Done today', value: total ? `${reminders.doneToday || 0} of ${total} reminder${total === 1 ? '' : 's'}` : 'nothing due' });
  return { left: upcoming.length + events.filter((e) => e.start > now).length, rows };
}

/** The line under the clock: "Sat 20 Dec · Design review 14:00" (or "next event 14:00" with names off). */
export function clockLine({ now, calendar = {} }) {
  const next = todaysEvents(now, calendar).find((e) => e.start > now);
  if (!next) return dateLine(now);
  return `${dateLine(now)} · ${eventName(next, calendar) || 'next event'} ${hhmm(next.start)}`;
}
const fill = (msLeft) => Math.round(Math.min(1, Math.max(0, 1 - msLeft / BAR_MS)) * 100);

// ------------------------------------------------------------------ Day dial

const HOUR = 60 * 60 * 1000;
/** Clock-face angle in degrees (0 = 12 o'clock, clockwise) for a time of day. */
export const dialAngle = (ms) => { const d = new Date(ms); return (((d.getHours() % 12) + d.getMinutes() / 60) / 12) * 360; };

/**
 * The day as a clock face: the hand at now; reminders as dots and meetings as arcs, for the hour behind
 * and the eleven ahead, so no two times share a place on the face. Past ones are dim. An arc carries the
 * meeting's name and time (shown on hover only) when the feed sent a name.
 * @returns { hand, dots: [{ angle, past }], arcs: [{ from, to, past, title? }], toGo }
 */
export function dialMarks({ now, times = [], events = [] }) {
  const from = now - HOUR, to = now + 11 * HOUR;
  const dots = times.filter((t) => t >= from && t < to).map((t) => ({ angle: dialAngle(t), past: t < now }));
  const arcs = events.filter((e) => Number.isFinite(e?.start) && e.start < to && (e.end ?? e.start) > from).map((e) => {
    const s = Math.max(e.start, from), f = Math.min(e.end ?? e.start + 30 * 60000, to);
    const arc = { from: dialAngle(s), to: dialAngle(s) + ((f - s) / (12 * HOUR)) * 360, past: f <= now };
    return typeof e.title === 'string' && e.title ? { ...arc, title: `${e.title} ${hhmm(e.start)}` } : arc;
  });
  const toGo = dots.filter((d) => !d.past).length + arcs.filter((a) => !a.past).length;
  return { hand: dialAngle(now), dots, arcs, toGo };
}

// ------------------------------------------------------------------ Service lights and Health

export const modelShort = (id) => (/haiku/i.test(id) ? 'Haiku' : /sonnet/i.test(id) ? 'Sonnet' : /opus/i.test(id) ? 'Opus' : 'Claude');

/**
 * What is working, from what the window and the server already know.
 * @param s { online, claude ('ok'|'missing'|'invalid'|…), paused, voice: 'elevenlabs'|'browser', voiceKey ('ok'|'missing'|…),
 *            voiceOut (premium voice failed), muted, ears: 'flux'|'chrome', earsKey, earsFellBack, google, spend: { state, percent } }
 * @returns { voiceName, earsName, lights: [{ name, look }], health: [{ word, look, text }], ok, total }
 *   look: 'on' | 'amber' | 'off'
 */
export function services(s) {
  const premiumVoice = s.voice === 'elevenlabs' && !s.voiceOut;
  const voiceName = premiumVoice ? 'ElevenLabs' : forThisComputer('Mac voice');
  const voiceBackup = !premiumVoice && (s.voiceOut || (s.voiceKey && s.voiceKey !== 'missing'));
  const flux = s.ears === 'flux' && !s.earsFellBack;
  const earsName = flux ? 'Deepgram' : 'Chrome';
  const earsBackup = !flux && (s.earsFellBack || (s.earsKey && s.earsKey !== 'missing'));
  const brainOk = s.online !== false && s.claude === 'ok' && !s.paused;
  const google = { ok: ['on', 'OK', 'Google'], login: ['amber', 'Out', 'Google login · sign in again'], permission: ['amber', 'Ask', 'Google · permission needed'],
    error: ['amber', 'Wait', 'Google · not reachable'], unknown: ['off', '—', 'Google · not checked yet'] }[s.google] || ['off', '—', 'Google · not checked yet'];
  const spendState = s.spend?.state;
  const health = [
    s.online === false ? { word: 'Off', look: 'amber', text: 'Internet · offline' } : { word: 'OK', look: 'on', text: 'Internet' },
    s.paused ? { word: 'Pause', look: 'amber', text: 'Claude · monthly limit' }
      : s.claude === 'ok' ? { word: 'OK', look: 'on', text: `Claude${Number.isFinite(s.lastReplyMs) ? ` · ${(s.lastReplyMs / 1000).toFixed(1)} s` : ''}` }
        : { word: 'Off', look: 'amber', text: s.claude === 'missing' ? 'Claude · key not set up' : 'Claude · not reachable' },
    s.voiceOut ? { word: 'Text', look: 'amber', text: 'Voice · replying in text' }
      : { word: voiceBackup ? 'Back' : 'OK', look: voiceBackup ? 'amber' : 'on', text: `Voice · ${voiceName}${voiceBackup ? ' (backup)' : ''}` },
    { word: earsBackup ? 'Back' : 'OK', look: earsBackup ? 'amber' : 'on', text: `Ears · ${earsName}${earsBackup ? ' (backup)' : ''}` },
    { word: google[1], look: google[0], text: google[2] },
    spendState === 'paused' ? { word: 'Pause', look: 'amber', text: 'Spending · limit reached' }
      : spendState === 'warning' ? { word: 'Soon', look: 'amber', text: `Spending · ${s.spend.percent}% used` }
        : { word: 'OK', look: 'on', text: `Spending${Number.isFinite(s.spend?.percent) ? ` · ${s.spend.percent}% used` : ''}` },
  ];
  const lights = [
    { name: 'Brain', look: brainOk ? 'on' : 'amber' },
    { name: 'Voice', look: s.voiceOut || voiceBackup ? 'amber' : 'on' },
    { name: 'Ears', look: earsBackup ? 'amber' : 'on' },
    { name: 'Google', look: google[0] },
  ];
  return { voiceName, earsName, lights, health, ok: health.filter((h) => h.look === 'on').length, total: health.length };
}

// ------------------------------------------------------------------ Session (bottom right)

/** Replies today, kept in Chrome on this Mac: a count and the total time, nothing else. */
export function addReply(stats, ms, day) {
  const s = stats && stats.day === day && Number.isFinite(stats.n) && Number.isFinite(stats.ms) ? stats : { day, n: 0, ms: 0 };
  return Number.isFinite(ms) && ms >= 0 && ms < 120000 ? { day, n: s.n + 1, ms: s.ms + ms } : s;
}
/** "23 · avg 1.8 s", or "0" before the first reply today. */
export function repliesLine(stats, day) {
  if (!stats || stats.day !== day || !stats.n) return { n: '0', avg: '—' };
  return { n: String(stats.n), avg: `${(stats.ms / stats.n / 1000).toFixed(1)} s` };
}
