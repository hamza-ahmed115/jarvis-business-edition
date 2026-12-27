// Talks to Jarvis's local server. The server holds the keys; this page never sees them.

const JSON_HEADERS = { 'Content-Type': 'application/json' };

// A new id each time the window opens: a fresh conversation. It is saved on the Mac as one past
// conversation (Step 2); earlier ones are on the Memory page.
const sessionId = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));
/** This window's conversation id (the Business page puts approval cards into this conversation). */
export const currentSessionId = () => sessionId;

// The talking model picked in the window (AC-55); '' = whatever the server is set up with.
let chosenModel = '';
export function setModel(id) { chosenModel = id || ''; }

// Memory events in a reply stream: "Saved to memory" (memory), "Forget this?" (forget) and a
// past conversation an answer came from (source). The window shows them (ui.js).
let memoryListener = null;
export function onMemoryEvent(fn) { memoryListener = fn; }
const MEMORY_EVENTS = new Set(['memory', 'forget', 'source']);

// Google events in a reply stream (Step 3a): the email list to show in the chat (emails), and a
// Google login that has expired (google). The window shows them (ui.js).
let googleListener = null;
export function onGoogleEvent(fn) { googleListener = fn; }
const GOOGLE_EVENTS = new Set(['emails', 'google']);

// Approval cards in a reply stream (Steps 3b, 3c): a card to show or update (action).
let actionListener = null;
export function onActionEvent(fn) { actionListener = fn; }

// While a "Forget this?" card is open, every message carries what it has ticked, so a spoken
// or typed "yes" deletes exactly what the Forget button would (BUG-44).
let forgetTicks = () => null;
export function setForgetTicks(fn) { forgetTicks = fn; }

// Step 4a: reminder notes (reminder) and alert changes made by the owner's words (alert) in a reply stream.
let alertListener = null;
export function onAlertEvent(fn) { alertListener = fn; }
// The alert on top of the screen: every message carries its key, so "done" or "snooze" answers it
// (judged on the server, in code).
let alertTop = () => null;
export function setAlertTop(fn) { alertTop = fn; }
// Step 4b: a reply refused at the monthly limit comes with the spending view.
let spendListener = null;
export function onSpendEvent(fn) { spendListener = fn; }

// Screen tasks: progress, Jarvis's questions and the end, from a reply stream (screen); { kind: 'closed' }
// when that stream ends, so the window never shows a task as running after its reply is gone.
let screenListener = null;
export function onScreenEvent(fn) { screenListener = fn; }
// Website jobs: the before and after pictures (site, kind 'preview'), cleared when the job or its reply ends.
let siteListener = null;
export function onSiteEvent(fn) { siteListener = fn; }

// Jarvis using its own window because the owner asked: open or close a page, or draw one again after a change (page).
let pageListener = null;
export function onPageEvent(fn) { pageListener = fn; }

// The card's "Steps n/4": each finished Claude call of the reply being written (a number only).
let stepListener = null;
export function onStepEvent(fn) { stepListener = fn; }

function post(path, body, signal) {
  return fetch(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body), signal });
}

export async function getStatus(recheck = false) {
  const res = await fetch(`/api/status${recheck ? '?recheck=1' : ''}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.json();
}

/** The HUD panels' data: kinds, counts, times and status words only (server/hud.js). null if unreachable. */
export async function getHud() {
  try {
    const res = await fetch('/api/hud', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

/** What the HUD shows when the headlines can't be had: nothing, and no word about Google. */
export const NO_HEADLINES = Object.freeze({ state: 'unknown', names: false, events: [], unread: null, more: false, senders: [] });
/**
 * The HUD's calendar and email headlines (docs/hud-headlines-plan.md): today's meetings (name, start,
 * end) and the important-unread count with up to 3 senders; names only when Settings allows. A POST,
 * so Chrome sends Jarvis's Origin, which the server requires. Reading email can take a few seconds.
 */
export async function hudCalendarFeed() {
  try {
    const res = await fetch('/api/hud/calendar', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', cache: 'no-store', signal: AbortSignal.timeout(45000),
    });
    return res.ok ? await res.json() : NO_HEADLINES;
  } catch { return NO_HEADLINES; }
}

export async function getHealth() {
  const res = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`health ${res.status}`);
  return res.json();
}

/** The `brain` the conversation controller uses. */
export const brain = {
  /**
   * Stream a reply. Resolves { stopReason } or { error: kind }.
   * kind: 'key' | 'busy' | 'service' | 'offline' | 'slow' | 'limit' | 'aborted' | 'server-down'
   */
  async chat(text, { onStart, onText, onLookup, maybeEcho = false }, signal) {
    let res;
    try {
      const body = { sessionId, text };
      if (maybeEcho) body.maybeEcho = true;     // may be Jarvis's own last word (BUG-57)
      if (chosenModel) body.model = chosenModel;
      const ticks = forgetTicks();
      if (ticks) body.forgetTicks = ticks;
      const top = alertTop();
      if (top) body.alertKey = top;
      res = await post('/api/chat', body, signal);
    } catch {
      return { error: signal?.aborted ? 'aborted' : 'server-down' };
    }
    if (!res.ok || !res.body) return { error: 'service' };
    stepListener?.(0);                       // a new reply: no Claude calls yet
    const reader = res.body.getReader();
    // An interruption aborts this stream; that is expected, not a problem to log.
    reader.closed?.catch(() => {});
    const decoder = new TextDecoder();
    let buf = '';
    let outcome = { error: 'service' };   // if the stream just stops, treat it as a failure
    const handle = (line) => {
      if (!line.trim()) return;
      const ev = JSON.parse(line);
      if (ev.type === 'start') onStart?.(ev.replyId);
      else if (ev.type === 'text') onText?.(ev.text);
      else if (ev.type === 'done') outcome = { stopReason: ev.stopReason };
      else if (ev.type === 'error') outcome = { error: ev.kind };
      else if (ev.type === 'lookup') onLookup?.(ev.what, !!ev.quiet);
      else if (MEMORY_EVENTS.has(ev.type)) memoryListener?.(ev);
      else if (GOOGLE_EVENTS.has(ev.type)) googleListener?.(ev);
      else if (ev.type === 'action') actionListener?.(ev.action);
      else if (ev.type === 'reminder' || ev.type === 'alert') alertListener?.(ev);
      else if (ev.type === 'spend') spendListener?.(ev.view);
      else if (ev.type === 'screen') screenListener?.(ev);
      else if (ev.type === 'site') siteListener?.(ev);
      else if (ev.type === 'page') pageListener?.(ev);
      else if (ev.type === 'step' && Number.isInteger(ev.n)) stepListener?.(ev.n);
    };
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          handle(line);
        }
      }
      handle(buf);   // a last line without a newline
    } catch {
      return { error: signal?.aborted ? 'aborted' : 'offline' };
    } finally {
      screenListener?.({ kind: 'closed' });
      siteListener?.({ kind: 'clear', reason: 'reply-ended' });
    }
    return outcome;
  },

  spoken(replyId, text, interrupted, discard) {
    return post('/api/spoken', { sessionId, replyId, text, interrupted, discard }).catch(() => {});
  },

  timing(ms, kind, voice, parts) {
    // Numbers only, plus which listening heard the turn ('flux' or 'chrome'): never the owner's words.
    post('/api/timing', { ms, kind, voice, ears: parts?.ears, parts }).catch(() => {});
  },

  /**
   * What stopped or lowered Jarvis while speaking (AC-57), or what natural listening's stream
   * did (doze, wake, reconnect); ms is an optional time. Diagnostics only: no words are sent.
   */
  event(type, ms) {
    post('/api/event', typeof ms === 'number' ? { type, ms } : { type }).catch(() => {});
  },

  /**
   * The owner has started talking, or the window opened or came back to the front: the server readies its
   * connections to Claude and the voice (free), and makes sure Claude still has Jarvis's fixed
   * instructions cached (a fraction of a cent, and only when that may have expired).
   */
  warm() {
    post('/api/warm', { prime: true, ...(chosenModel ? { model: chosenModel } : {}) }).catch(() => {});
  },
};

/**
 * The Memory page and the memory notes (AC-19 to AC-21). Each call resolves with the server's
 * answer, or { error: kind } ('save' = the Mac couldn't write, 'service' = anything else).
 */
async function memoryCall(action, body = {}) {
  try {
    const res = await post(`/api/memory/${action}`, body);
    const data = await res.json().catch(() => ({}));
    return res.ok ? data : { error: data.kind || 'service' };
  } catch {
    return { error: 'server-down' };
  }
}
export const memoryApi = {
  list: () => memoryCall('list'),
  search: (q) => memoryCall('search', { q }),
  conversation: (id) => memoryCall('conversation', { id }),
  edit: (id, text) => memoryCall('edit', { id, text }),
  remove: (id) => memoryCall('delete', { id }),
  undo: (changeId) => memoryCall('undo', { changeId }),
  deleteConversation: (id, withFacts) => memoryCall('delete-conversation', { id, withFacts }),
  deleteAll: () => memoryCall('delete-all', { confirm: 'delete' }),
  /** The "Forget this?" card's buttons: decision 'forget' (with the ticked facts and passages) or 'keep'. */
  forget: (proposalId, decision, factIds, passageIds) => memoryCall('forget', { sessionId, proposalId, decision, factIds, passageIds }),
};

/**
 * The Memory page's Files tab. `add(file)` sends the file's bytes as they are (not JSON); the server
 * reads it on this Mac. Each resolves the server's answer, or { error } / { ok: false, kind }.
 */
export const filesApi = {
  list: () => post('/api/files/list', {}).then(async (r) => (r.ok ? r.json() : { error: 'service' })).catch(() => ({ error: 'server-down' })),
  remove: (id) => post('/api/files/remove', { id }).then(async (r) => (r.ok ? r.json() : { error: r.status === 404 ? 'missing' : 'service' })).catch(() => ({ error: 'server-down' })),
  async add(file) {
    try {
      const res = await fetch('/api/files/add', {
        method: 'POST', body: file,
        headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name) },
      });
      const data = await res.json().catch(() => ({}));
      return res.status === 413 ? { ok: false, kind: 'too-big' } : data.ok !== undefined ? data : { ok: false, kind: 'damaged' };
    } catch { return { ok: false, kind: 'server-down' }; }
  },
};

/**
 * An approval card's button (AC-32): decision 'approve' | 'draft' | 'retry' | 'cancel'.
 * Resolves { action, say, google } or { error: 'stale' | 'server-down' | 'service', action? }.
 */
export async function decideAction(actionId, decision) {
  try {
    const res = await post('/api/action', { sessionId, actionId, decision });
    const data = await res.json().catch(() => ({}));
    return res.ok ? data : { error: data.kind || 'service', action: data.action || null };
  } catch {
    return { error: 'server-down' };
  }
}

/**
 * A screen task's Stop button / Esc, and the owner's answer to its question (what the owner said or typed;
 * the server classifies it). answer() gives { ok, result } or null if it couldn't be delivered.
 */
export const screenApi = {
  stop: () => post('/api/screen/stop', {}).catch(() => {}),
  answer: (id, text, how) => post('/api/screen/decide', { id, answer: String(text || '').slice(0, 300), how })
    .then((res) => res.json()).catch(() => null),
};

/** The Activity page (AC-35): { rows } or { error }. */
export async function activityList() {
  try {
    const res = await post('/api/activity/list', {});
    return res.ok ? await res.json() : { error: 'service' };
  } catch {
    return { error: 'server-down' };
  }
}

/** "Check again" after signing in to Google: { ok, actions } or { ok: false, kind }. */
export async function checkGoogle() {
  try {
    const res = await post('/api/google/check', { sessionId });
    return await res.json();
  } catch {
    return { ok: false, kind: 'server-down' };
  }
}

/** Technical details go to the log file on the Mac, never on screen. */
export function logProblem(where, message) {
  post('/api/log', { where, message: String(message) }).catch(() => {});
}

/** Premium voice audio for one sentence (MP3), or an error kind. */
export async function fetchSpeech(text, signal) {
  const res = await post('/api/tts', { text }, signal);
  if (!res.ok) {
    let kind = 'service';
    try { kind = (await res.json()).kind || kind; } catch { /* keep 'service' */ }
    const err = new Error(`tts ${res.status}`); err.kind = kind; throw err;
  }
  return res.blob();
}

/** Step 4a: alerts, reminders and settings. Each resolves with the server's answer or { error }. */
async function call(pathName, body = {}) {
  try {
    const res = await post(pathName, body);
    const data = await res.json().catch(() => ({}));
    return res.ok ? data : { error: data.kind || 'service', ...data };
  } catch {
    return { error: 'server-down' };
  }
}
export const alertsApi = {
  poll: () => call('/api/alerts/poll'),
  act: (key, action) => call('/api/alerts/act', { key, action }),
  brief: (action) => call('/api/alerts/brief', { action }),
};
/** The cards of agents Jarvis sent (server/agents/): Stop, Open the result, Dismiss. Each gives { ok } or { error }. */
export const agentsApi = {
  stop: (id) => call('/api/agents/stop', { id }),
  open: (id) => call('/api/agents/open', { id }),
  dismiss: (id) => call('/api/agents/dismiss', { id }),
};
export const remindersApi = {
  list: () => call('/api/reminders/list'),
  change: (id, day, time, text) => call('/api/reminders/change', { id, day, time, text }),
  remove: (id) => call('/api/reminders/delete', { id }),
  undo: (id) => call('/api/reminders/undo', { id }),
};
export const settingsApi = {
  get: () => call('/api/settings/get'),
  set: (changes) => call('/api/settings/set', { changes }),
  /** Test mode only: { at } | { addMs } | { real: true } */
  clock: (change) => call('/api/test/clock', change),
  /** Test mode only: pretend this many dollars were spent this month (Step 4b). */
  testSpend: (dollars) => call('/api/test/spend', { dollars }),
  /** Open Jarvis's own Chrome window (to sign in to sites there): { ok } or { ok: false, line }. */
  openBrowser: () => call('/api/screen/browser'),
};
/** Settings → Websites: the list, the Mac's folder picker, and adding a site (Jarvis copies the folder). */
export const sitesApi = {
  list: () => call('/api/sites/list'),
  choose: () => call('/api/sites/choose'),
  add: (name, folder) => call('/api/sites/add', { name, folder }),
};
/** Step 4b: "Continue this month anyway" (only from the owner's click). */
export const spendApi = {
  continue: () => call('/api/spend/continue'),
};
