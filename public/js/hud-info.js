// Fills the HUD panels with real information (docs/design/hud-panel-ideas.html, "my picks"): service
// lights, Today, Activity, Day dial, Health, Last job, Session, the card's Steps / Today / model, and
// the date under the clock. The words come from js/hud-data.js; the numbers from the server's
// /api/hud (kinds, counts, times and status words only) and from what this window already knows.
// Plus the calendar and email headlines (plan C, api.js hudCalendarFeed): meeting names and times and
// up to 3 sender names, only when Settings allows. Never anything the owner said, anything from memory,
// reminder text, email subjects or text.
// Only textContent is set; panels that aren't showing are still cheap (a few lines of text).

import { feedLines, lastJobLines, todayPanel, dialMarks, services, modelShort, money, clockLine, addReply, repliesLine } from './hud-data.js';
import { NO_HEADLINES } from './api.js';

const REFRESH_MS = 20 * 1000;     // the server's numbers
const CLOCK_MS = 30 * 1000;       // countdowns and the dial's hand
const REPLIES_KEY = 'jarvis.hudReplies';
const SVG = 'http://www.w3.org/2000/svg';

const localDay = (ms) => new Date(ms).toDateString();

/**
 * @param root      #hudRoot
 * @param settings  chat-mode.js settings (Chrome's storage on this Mac)
 * @param getHud    () => Promise<view | null>   (api.js)
 * @param getCalendar () => Promise<headlines>  (api.js hudCalendarFeed)
 * @param onData    (hud) => {}  after each refresh (the reminders badge, the Today tab)
 */
export function createHudInfo({ root, settings, getHud, getCalendar, onData = () => {} }) {
  const q = (name) => root.querySelector(`[data-h="${name}"]`);
  const set = (name, text) => { const e = q(name); if (e && e.textContent !== text) e.textContent = text; };
  let hud = null, calendar = NO_HEADLINES, soonTimer = null;
  const svc = { online: true, claude: 'ok', paused: false, voice: 'browser', voiceKey: 'missing', voiceOut: false, muted: false,
    ears: 'chrome', earsKey: 'missing', earsFellBack: false, google: 'unknown', spend: null, lastReplyMs: null, model: '' };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  // ---- service lights, the engines line, Health, the model, voice on/muted
  function renderServices() {
    const s = services(svc);
    const model = modelShort(svc.model);
    set('engines', `${model} · voice ${s.voiceName} · ears ${s.earsName}`);
    set('engines2', `${s.voiceName} · ${s.earsName}`);
    set('mode', model);
    set('model', model);
    set('voiceState', svc.muted ? 'muted' : 'on');
    const lights = q('lights');
    if (lights) {
      lights.textContent = '';
      for (const l of s.lights) {
        const tag = el('span', l.look, null);
        tag.append(el('i'), l.name);
        tag.title = `${l.name}: ${l.look === 'on' ? 'working' : l.look === 'amber' ? 'on a backup or needs a look' : 'off or not checked yet'}`;
        lights.appendChild(tag);
      }
    }
    set('healthOk', `${s.ok} of ${s.total}`);
    const list = q('health');
    if (list) {
      list.textContent = '';
      for (const h of s.health) { const li = el('li'); li.append(el('span', h.look, h.word), el('span', '', h.text)); list.appendChild(li); }
    }
  }

  // ---- Today, the Day dial and the date (times and counts only)
  function renderToday() {
    const now = Date.now();
    set('date', clockLine({ now, calendar }));
    const dateEl = q('date'); if (dateEl) dateEl.title = dateEl.textContent;   // the whole line on hover when it's cut
    if (!hud) return;
    const t = todayPanel({ now, reminders: hud.reminders, calendar });
    set('todayLeft', String(t.left));
    const box = q('todayRows');
    if (box) {
      box.textContent = '';
      for (const r of t.rows) {
        const row = el('div', ['row', r.warn ? 'warn' : '', r.long ? `cut-${r.long}` : ''].filter(Boolean).join(' '));
        row.append(el('span', '', r.label), el('span', 'v num', r.value));
        box.appendChild(row);
        if (r.bar != null) { const bar = el('div', 'bar'); const i = el('i'); i.style.width = `${r.bar}%`; bar.appendChild(i); box.appendChild(bar); }
      }
    }
    drawDial(dialMarks({ now, times: hud.reminders.times, events: calendar.events || [] }));
  }

  function drawDial(m) {
    set('toGo', String(m.toGo));
    const slot = q('dial');
    if (!slot) return;
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('aria-hidden', 'true');
    const add = (tag, attrs) => { const e = document.createElementNS(SVG, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); svg.appendChild(e); return e; };
    const at = (r, deg) => { const a = ((deg - 90) * Math.PI) / 180; return [50 + r * Math.cos(a), 50 + r * Math.sin(a)]; };
    for (const r of [46, 32, 18]) add('circle', { cx: 50, cy: 50, r, class: 'ring' });
    for (let h = 0; h < 12; h++) {
      const [x1, y1] = at(46, h * 30), [x2, y2] = at(h % 3 ? 43.5 : 41, h * 30);
      add('line', { x1, y1, x2, y2, class: 'tick' });
    }
    for (const [h, t] of [[0, '12'], [3, '3'], [6, '6'], [9, '9']]) {
      const [x, y] = at(36, h * 30);
      add('text', { x, y: y + 1.8, class: 'hour' }).textContent = t;
    }
    for (const a of m.arcs) {
      const [x1, y1] = at(46, a.from), [x2, y2] = at(46, a.to);
      const arc = add('path', { d: `M${x1} ${y1} A46 46 0 ${a.to - a.from > 180 ? 1 : 0} 1 ${x2} ${y2}`, class: a.past ? 'arc past' : 'arc' });
      // The meeting's name shows on hover only (a native tooltip), never on the face itself.
      if (a.title) { const t = document.createElementNS(SVG, 'title'); t.textContent = a.title; arc.appendChild(t); }
    }
    // The sweep: a soft wedge trailing the hand, then the hand at now.
    const [wx, wy] = at(46, m.hand - 27), [hx, hy] = at(46, m.hand);
    add('path', { d: `M50 50 L${wx} ${wy} A46 46 0 0 1 ${hx} ${hy} Z`, class: 'sweep' });
    add('line', { x1: 50, y1: 50, x2: hx, y2: hy, class: 'hand' });
    for (const d of m.dots) { const [x, y] = at(46, d.angle); add('circle', { cx: x, cy: y, r: 2.6, class: d.past ? 'dot past' : 'dot' }); }
    add('circle', { cx: 50, cy: 50, r: 1.6, class: 'pin' });
    slot.replaceChildren(svg);
  }

  // ---- Activity, Last job, memory counts, the card's Today
  function renderServer() {
    if (!hud) return;
    const feed = q('feed');
    if (feed) {
      feed.textContent = '';
      const lines = feedLines(hud.activity);
      if (!lines.length) feed.appendChild(el('li', 'empty', 'Nothing yet today'));
      for (const l of lines) {
        const li = el('li');
        const text = el('span', '', l.text);
        if (l.ok) text.append(' · ', el('span', 'ok', l.ok));
        li.append(el('span', '', l.time), text);
        feed.appendChild(li);
      }
    }
    const job = lastJobLines(hud.lastJob);
    set('jobName', job.name); set('jobResult', job.result); set('jobCost', job.cost);
    set('facts', String(hud.memory.facts)); set('files', String(hud.memory.files));
    set('today', money(hud.spend.today)); set('today2', money(hud.spend.today));
    // The Google light: the headlines' word when they have one (it includes the email read), else the calendar's.
    svc.google = calendar.state && calendar.state !== 'unknown' ? calendar.state : hud.google;
  }

  function renderReplies() {
    const day = localDay(Date.now());
    let stats = null;
    try { stats = JSON.parse(settings.get(REPLIES_KEY, 'null')); } catch { stats = null; }
    const r = repliesLine(stats, day);
    set('replies', r.n); set('avg', r.avg);
  }

  async function refresh() {
    const [h, c] = await Promise.all([getHud(), getCalendar()]);
    if (h) hud = h;
    if (c) calendar = c;
    renderServer(); renderServices(); renderToday(); renderReplies();
    onData(hud);
  }

  return {
    start() {
      renderServices(); renderToday(); renderReplies();
      void refresh();
      setInterval(() => { if (!document.hidden) void refresh(); }, REFRESH_MS);
      setInterval(() => { if (!document.hidden) renderToday(); }, CLOCK_MS);
    },
    refresh,
    /** Something the panels count just happened (a reminder, a memory save, an approval card): look again shortly. */
    soon() { clearTimeout(soonTimer); soonTimer = setTimeout(() => void refresh(), 1500); },
    /** What the window knows about its services (status, fallbacks, online, spending). */
    setServices(part) { Object.assign(svc, part); renderServices(); },
    /** The card's Steps: Claude calls the current reply has used (of 4). */
    setSteps(n) { set('steps', String(Math.max(0, Math.min(9, n | 0)))); },
    /** A reply's time (the Last reply figure): counted for "Replies today", kept in Chrome on this Mac. */
    noteReply(ms) {
      let stats = null;
      try { stats = JSON.parse(settings.get(REPLIES_KEY, 'null')); } catch { stats = null; }
      settings.set(REPLIES_KEY, JSON.stringify(addReply(stats, ms, localDay(Date.now()))));
      svc.lastReplyMs = ms;
      renderReplies(); renderServices();
    },
    get data() { return { hud, calendar }; },
  };
}
