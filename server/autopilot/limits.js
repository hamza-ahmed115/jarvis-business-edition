// "You're the bottleneck": where work waits for the owner, worked out from Jarvis's own record (no Claude, no cost), and
// the few routine decisions the owner may let Jarvis take alone. Every one is off until switched on, is inside Jarvis only,
// and is written in the Activity record. Emails, calendar changes, money, new agents, new instructions and more access are
// not on the list and can't be added to it: this file has no way to do them.

import { createStore } from './store.js';

const DAY = 86_400_000;
export const RULES = {
  checkFacts: 'Fact-check an agent’s web research as soon as it finishes',
  tighten: 'Pause an agent whose facts fail, or take away a tool it doesn’t need',
  review: 'Review my agents once a day',
  drafts: 'Draft replies to new enquiries before I ask',
};
export const DEFAULT_PER_DAY = 3;
const MAX_PER_DAY = 10;
const OUTWARD = { email: 'Emails', 'event-add': 'New calendar events', 'event-move': 'Moved events', 'event-remove': 'Removed events', 'drive-save': 'Quotes saved to Drive' };

/** "4 minutes", "3 hours", "2 days". */
export function span(ms) {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'}`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hour${h === 1 ? '' : 's'}`;
  return `${Math.round(h / 24)} days`;
}
const middle = (l) => { const s = [...l].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };

/** The report, from the last 30 days. Pure. */
export function bottleneckReport({ entries = [], suggestions = [], leads = [], followups = 0, now = Date.now() }) {
  const cards = entries.filter((e) => e.kind in OUTWARD && now - e.proposedAt < 30 * DAY);
  const kinds = Object.entries(OUTWARD).map(([kind, title]) => {
    const of = cards.filter((e) => e.kind === kind);
    const answered = of.map((e) => ({ yes: !!e.approvals?.length, at: e.approvals?.[0]?.at ?? (e.cancel?.by ? e.cancel.at : null), from: e.proposedAt })).filter((a) => a.at);
    return { kind, title, asked: of.length, yes: answered.filter((a) => a.yes).length, no: answered.filter((a) => !a.yes).length, missed: of.filter((e) => e.cancel?.reason === 'timeout').length, wait: middle(answered.map((a) => a.at - a.from)) };
  }).filter((k) => k.asked);
  const waiting = [];
  const old = (l, at) => l.length && span(now - Math.min(...l.map(at)));
  if (suggestions.length) waiting.push({ what: `${suggestions.length} agent suggestion${suggestions.length === 1 ? '' : 's'}`, since: old(suggestions, (s) => s.at), go: 'agents' });
  if (leads.length) waiting.push({ what: `${leads.length} enquir${leads.length === 1 ? 'y' : 'ies'} with no reply`, since: old(leads, (l) => l.receivedAt), go: 'leads' });
  if (followups) waiting.push({ what: `${followups} follow-up${followups === 1 ? '' : 's'} ready to look at`, since: null, go: 'leads' });
  const missed = kinds.reduce((n, k) => n + k.missed, 0);
  const asked = kinds.reduce((n, k) => n + k.asked, 0);
  const summary = !asked && !waiting.length ? 'Nothing is waiting for you.'
    : [waiting.length ? `${waiting.length} thing${waiting.length === 1 ? '' : 's'} waiting for you now.` : 'Nothing is waiting for you now.',
      asked ? `In the last 30 days Jarvis asked you ${asked} time${asked === 1 ? '' : 's'}${missed ? `, and ${missed} timed out before you answered` : ''}.` : ''].filter(Boolean).join(' ');
  return { summary, waiting, kinds: kinds.map((k) => ({ ...k, waitText: k.wait ? span(k.wait) : '' })) };
}

const dayOf = (ms) => new Date(ms).toDateString();

/**
 * The switches and what they start. `team`, `leads`: the features they act on.
 * tick() is called about once a minute while Jarvis runs.
 */
export function createLimits({ root = null, team = null, leads = null, brain = () => null, spend = null, activity = null, logs = null, now = Date.now } = {}) {
  const store = createStore({ root, name: 'limits', logs, ok: { perDay: (n) => Number.isInteger(n) && n >= 1 && n <= MAX_PER_DAY, used: (n) => n >= 0 }, empty: () => ({ rules: {}, perDay: DEFAULT_PER_DAY, day: '', used: 0, reviewDay: '', leadsAt: 0 }) });
  const on = (k) => store.data.rules[k] === true;
  const note = (line) => { const t = now(); activity?.record?.({ id: `l${t.toString(36)}${Math.random().toString(36).slice(2, 7)}`, kind: 'team', proposedAt: t, endedAt: t, state: 'done', facts: { auto: 'within your limits' }, line }); };
  let ticking = false;

  /** One paid automatic job, if today's number and the monthly limit allow it. Counted before it starts. */
  function take() {
    if (spend?.blocked?.() || !brain()?.ready) return false;
    const today = dayOf(now());
    if (store.data.day === today && store.data.used >= store.data.perDay) return false;
    return store.commit((d) => { if (d.day !== today) { d.day = today; d.used = 0; } d.used += 1; }).ok;
  }

  return {
    view: () => ({ rules: Object.entries(RULES).map(([id, label]) => ({ id, label, on: on(id) })), perDay: store.data.perDay, usedToday: store.data.day === dayOf(now()) ? store.data.used : 0 }),
    /** OWNER only (the page's endpoint). */
    set({ rule, on: value, perDay } = {}) {
      if (perDay !== undefined) {
        const n = Number(perDay);
        if (!Number.isInteger(n) || n < 1 || n > MAX_PER_DAY) return { ok: false, kind: 'number' };
        return store.commit((d) => { d.perDay = n; });
      }
      if (!Object.hasOwn(RULES, rule) || typeof value !== 'boolean') return { ok: false, kind: 'bad' };
      const out = store.commit((d) => { d.rules[rule] = value; });
      if (out.ok) note(`You switched ${value ? 'on' : 'off'}: ${RULES[rule]}`);
      return out;
    },

    /** team.js: a saved agent's own job has finished. */
    onRun({ agent, run }) {
      if (!on('checkFacts') || run.state !== 'done' || !run.resultId || !agent.tools.includes('web')) return;
      setImmediate(() => {
        // The switch may have gone off, or the slot been taken, in the meantime.
        if (!on('checkFacts') || team.view().busy || !take()) return;
        const out = team.checkFacts({ result: run.resultId });
        if (out.ok) note(`Started a fact check of the ${agent.name} agent’s latest result`);
      });
    },
    /** team.js: a review or fact check left suggestions. Only ones that take something away are applied. */
    onSuggestions() {
      if (!on('tighten')) return;
      for (const s of team.tightening()) team.approve(s, { by: 'limits' });
    },

    async tick() {
      if (ticking) return;
      ticking = true;
      const started = store.epoch;            // "Delete everything" in the middle: stop, and write nothing back
      try {
        const today = dayOf(now());
        if (on('review') && store.data.reviewDay !== today && team && !team.reviewing && team.view().agents.some((a) => a.runs.length) && take()) {
          store.commit((d) => { d.reviewDay = today; });       // one try a day, also when it fails
          team.reviewLater();
          note('Started today’s review of your agents');
        }
        if (on('drafts') && leads && now() - store.data.leadsAt > 60 * 60_000) {
          store.commit((d) => { d.leadsAt = now(); });
          const v = await leads.refresh();
          for (const l of (v.ok ? v.items : []).filter((x) => !x.answered && !x.draft && x.address)) {
            if (started !== store.epoch || !on('drafts') || !take()) break;
            const out = await leads.draft(l.id);
            if (out.ok && started === store.epoch) note('Drafted a reply to a new enquiry. It’s in Leads, not sent');
          }
        }
      } catch (err) { logs?.error('limits', `an automatic job failed (${err.kind || 'error'})`); } finally { ticking = false; }
    },
    reset() { store.reset(); },
  };
}
