// The Settings page (docs/wireframes/settings.html). Spending comes first (Step 4b: this month's
// estimate, the monthly limit, the voice prices, the safety cap and the Anthropic Console safety
// net), then Alerts (Step 4a): morning brief time, meeting heads-up, quiet hours and browser
// notifications. Changes save straight away, with a small "Saved" beside the setting (the limit has
// its own Save button). Stored on this Mac in business-data/settings.json. Voice and Conversation settings
// live elsewhere for now. In test mode only, a "Test clock" section moves Jarvis's "now" to try the
// brief and reminders, and "Test spend" pretends an amount was spent.

import { notificationStatus } from './alert-notes.js';
import { askNotifications } from './alerts.js';
import { money, checkLimit, limitHint, safetyCapText, overrideText, CONSOLE_STEPS, LIMIT_MAX } from './spend-notes.js';
import { forThisComputer } from './windows-words.js';

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function button(label, cls, onClick) {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}
const permission = () => (typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);

/**
 * @param root      the overlay element (#settings)
 * @param api       settingsApi (api.js)
 * @param onChange  () => void after a setting or the test clock changed (the alerts ask again)
 */
// Screen tasks: the models Jarvis may use for clicking (server/screen/limits.js keeps the same list).
const SCREEN_MODEL_CHOICES = [['claude-sonnet-5-5', 'Claude Sonnet 5.5'], ['claude-haiku-5-5', 'Claude Haiku 5.5']];

export function createSettingsPage({ root, api, sites = null, onChange = () => {}, onClose = () => {}, onSpend = () => {} }) {
  let opener = null;
  let editLimit = false;   // the limit box is open ("Change limit", or "Raise the limit")
  let showHow = false;     // the Anthropic Console steps are showing
  const sheet = el('div', 'sheet ticks setpage');
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-labelledby', 'setTitle');
  const head = el('div', 'mhead');
  const title = el('h1', '', 'Settings'); title.id = 'setTitle';
  head.append(title, el('span', 'spacer'), button('Close', 'iconbtn', () => close()));
  const content = el('div', 'mcontent');
  const foot = el('p', 'foot', forThisComputer('Changes save straight away. Everything here is stored only on this Mac.'));
  sheet.append(head, content, foot);
  root.appendChild(sheet);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || root.hidden) return;
    e.stopPropagation();
    close();
  }, true);

  /** One setting: name and hint on the left, the control and "Saved" on the right. */
  function row(name, hint, control) {
    const r = el('div', 'mrow srow');
    const left = el('div', 'grow');
    left.appendChild(el('div', 'sname', name));
    if (hint) left.appendChild(el('div', 'meta', hint));
    const saved = el('span', 'small dim ssaved'); saved.setAttribute('role', 'status');
    r.append(left, control, saved);
    return { r, saved };
  }
  function timeInput(value, label) {
    const i = el('input'); i.type = 'time'; i.value = value; i.required = true; i.setAttribute('aria-label', label);
    return i;
  }
  async function save(changes, saved) {
    const out = await api.set(changes);
    saved.textContent = out.error ? 'Couldn’t save' : 'Saved';
    saved.classList.toggle('err', !!out.error);
    setTimeout(() => { saved.textContent = ''; }, 2500);
    if (!out.error) onChange();
    if (out.spend) onSpend(out.spend);
    return out;
  }

  function render(data) {
    content.textContent = '';
    const s = data.settings;
    if (data.spend) content.appendChild(spending(data.spend));
    content.appendChild(general(s));
    content.appendChild(el('h2', 'mgroup', 'Alerts'));
    const list = el('div', 'mlist');

    const brief = timeInput(s.briefTime, 'Morning brief time');
    const b = row('Morning brief', 'Offered once a day, at this time or the first time you open Jarvis after it.', brief);
    brief.addEventListener('change', () => { if (brief.value) save({ briefTime: brief.value }, b.saved); });

    const mins = el('select'); mins.setAttribute('aria-label', 'Meeting heads-up');
    for (const m of [5, 10, 15, 30]) { const o = el('option', '', `${m} minutes before`); o.value = String(m); mins.appendChild(o); }
    mins.value = String(s.headsUpMinutes);
    const h = row('Meeting heads-up', 'Timed events on your main calendar. All-day events and ones you’ve declined get none.', mins);
    mins.addEventListener('change', () => save({ headsUpMinutes: Number(mins.value) }, h.saved));

    const eve = el('select'); eve.setAttribute('aria-label', 'Tomorrow’s meetings');
    const times = ['off', ...Array.from({ length: 10 }, (_, i) => `${12 + i}:00`)];
    if (!times.includes(s.tomorrowTime)) times.push(s.tomorrowTime);       // a time set by voice, like 18:30
    for (const v of times) { const o = el('option', '', v === 'off' ? 'Off' : `At ${v}`); o.value = v; eve.appendChild(o); }
    eve.value = s.tomorrowTime;
    const tm = row('Tomorrow’s meetings', 'Jarvis brings them up in the evening and asks if you need anything. Nothing is said when there are none.', eve);
    eve.addEventListener('change', () => save({ tomorrowTime: eve.value }, tm.saved));

    const ask = el('input'); ask.type = 'checkbox'; ask.setAttribute('role', 'switch'); ask.className = 'sswitch';
    ask.checked = s.listenAfterAsk !== false;
    ask.setAttribute('aria-label', 'Listen after asking');
    const la = row('Listen after asking', 'When Jarvis asks about your brief or tomorrow’s meetings, the microphone opens for about 8 seconds so you can just answer. Not while you’re in a meeting or Jarvis is off screen.', ask);
    ask.addEventListener('change', () => save({ listenAfterAsk: ask.checked }, la.saved));

    const from = timeInput(s.quietFrom, 'Quiet hours start'), to = timeInput(s.quietTo, 'Quiet hours end');
    const span = el('span', 'squiet'); span.append(from, el('span', 'dim', ' to '), to);
    const q = row('Quiet hours', 'Alerts still show, silently: no sound, no voice.', span);
    for (const i of [from, to]) i.addEventListener('change', () => { if (from.value && to.value) save({ quietFrom: from.value, quietTo: to.value }, q.saved); });

    const st = notificationStatus(permission());
    const box = el('span', 'snotify');
    box.appendChild(el('b', st.word === 'Allowed' ? 'ok' : st.word === 'Not allowed' ? 'warn' : '', st.word));
    if (st.canAsk) box.appendChild(button('Allow', 'btn xs', async () => { await askNotifications(); render(data); }));
    const n = row('Browser notifications', 'So alerts reach you when the Jarvis tab isn’t in front.', box);
    list.append(b.r, h.r, tm.r, la.r, q.r, n.r);
    if (st.help) list.appendChild(el('div', 'mrow small amberline', st.help));
    content.appendChild(list);
    content.appendChild(screenTasks(s));
    if (sites) content.appendChild(websites(s, data.sites || []));
    content.appendChild(agentLimits(s));

    if (data.testMode) content.appendChild(testClock(data));
  }

  /** General (plan C): whether meeting names and email senders show on the main screen. Off: counts only. */
  function general(s) {
    const wrap = el('section', 'general');
    wrap.appendChild(el('h2', 'mgroup', 'General'));
    const list = el('div', 'mlist');
    const box = el('input'); box.type = 'checkbox'; box.setAttribute('role', 'switch'); box.className = 'sswitch';
    box.checked = s.hudHeadlines !== false;
    box.setAttribute('aria-label', 'Show calendar and email on the main screen');
    const r = row('Show calendar and email on the main screen',
      'Your next meeting’s name and who sent important unread email. Off: counts only, useful when someone else can see the screen.', box);
    box.addEventListener('change', () => save({ hudHeadlines: box.checked }, r.saved));
    list.appendChild(r.r);
    wrap.appendChild(list);
    return wrap;
  }

  /** Screen tasks (server/screen/): Jarvis's browser, which Claude does the clicking, and the most one task may cost. */
  function screenTasks(s) {
    const wrap = el('section', 'screentasks');
    wrap.appendChild(el('h2', 'mgroup', 'Screen tasks'));
    const list = el('div', 'mlist');
    const model = el('select'); model.setAttribute('aria-label', 'Screen task model');
    for (const [value, label] of SCREEN_MODEL_CHOICES) { const o = el('option', '', label); o.value = value; model.appendChild(o); }
    model.value = s.screenModel;
    const m = row('Who does the clicking', 'Sonnet clicks more surely; Haiku costs much less.', model);
    model.addEventListener('change', () => save({ screenModel: model.value }, m.saved));
    const cap = el('input'); cap.type = 'number'; cap.min = '0.1'; cap.max = '10'; cap.step = '0.1';
    cap.value = String(s.screenDollars); cap.setAttribute('aria-label', 'Most one screen task may cost, in dollars');
    const box = el('span', 'smoney'); box.append(el('span', 'dim', '$'), cap);
    const c = row('Most one task may cost', 'Jarvis stops a task when it reaches this. It also counts towards the monthly limit.', box);
    cap.addEventListener('change', () => { const v = Number(cap.value); if (v >= 0.1 && v <= 10) save({ screenDollars: v }, c.saved); });
    // Jarvis works in its own Chrome window, with only the sign-ins the owner makes there.
    const open = button('Open Jarvis’s browser', 'btn xs', async () => {
      open.disabled = true;
      const r = await api.openBrowser();
      open.disabled = false;
      b.saved.textContent = r.ok ? 'Opened' : (r.line || 'Couldn’t open it. Please try again.');
    });
    const b = row('Jarvis’s browser', 'Screen tasks happen in this separate Chrome window. Sign in there to the sites you want Jarvis to use; Jarvis never types passwords.', open);
    list.append(b.r, m.r, c.r);
    wrap.appendChild(list);
    return wrap;
  }

  /**
   * Websites (server/sites/): the sites Jarvis's agents can work on, adding one (Jarvis copies the folder
   * into its own data folder and never changes the original), and the limits for one job.
   */
  function websites(s, list) {
    const wrap = el('section', 'websites');
    wrap.appendChild(el('h2', 'mgroup', 'Websites'));
    const box = el('div', 'mlist');
    if (!list.length) box.appendChild(el('div', 'mrow small dim', 'No websites yet. Add one below.'));
    for (const site of list) {
      const r = el('div', 'mrow srow');
      const left = el('div', 'grow');
      left.append(el('div', 'sname', site.name), el('div', 'meta', `Jarvis’s copy: ${site.folder}`));
      if (site.source) left.appendChild(el('div', 'meta', `Copied from ${site.source}`));
      r.appendChild(left);
      box.appendChild(r);
    }
    // Adding a site: a name, the folder (typed or picked with the Mac's folder picker), then Add.
    const form = el('div', 'mrow sitesadd');
    const name = el('input'); name.type = 'text'; name.placeholder = 'Name, e.g. Taylor Plumbing'; name.maxLength = 60; name.setAttribute('aria-label', 'Website name');
    const folder = el('input'); folder.type = 'text'; folder.placeholder = 'Folder: its full path, or click Choose folder…'; folder.setAttribute('aria-label', 'Website folder');
    const note = el('span', 'small dim ssaved'); note.setAttribute('role', 'status');
    const choose = button('Choose folder…', 'btn xs', async () => {
      choose.disabled = true;
      const out = await sites.choose();
      choose.disabled = false;
      if (out.ok && out.folder) folder.value = out.folder;
      else if (!out.cancelled) note.textContent = out.line || 'I couldn’t open the folder picker. Type the folder instead.';
    });
    const add = button('Add', 'btn xs', async () => {
      note.classList.remove('err');
      if (!name.value.trim() || !folder.value.trim()) { note.textContent = 'Give a name and a folder.'; return; }
      add.disabled = true;
      note.textContent = 'Copying…';
      const out = await sites.add(name.value.trim(), folder.value.trim());
      add.disabled = false;
      if (out.ok) { note.textContent = 'Added'; await refresh(); return; }
      note.textContent = out.line || 'I couldn’t add that site. Please try again.';
      note.classList.add('err');
    });
    const fields = el('div', 'grow sitesfields');
    fields.append(el('div', 'sname', 'Add a website'), name, el('span', 'sitesfolder'), note);
    fields.querySelector('.sitesfolder').append(folder, choose);
    fields.appendChild(el('div', 'meta', 'Jarvis makes its own copy of the folder (without installed packages, build files or secret files) and its agents only ever work on that copy. The original folder is never changed.'));
    form.append(fields, add);
    box.appendChild(form);
    // The limits for one job.
    const cap = el('input'); cap.type = 'number'; cap.min = '0.5'; cap.max = '25'; cap.step = '0.5';
    cap.value = String(s.siteDollars); cap.setAttribute('aria-label', 'Most one website job may cost, in dollars');
    const money = el('span', 'smoney'); money.append(el('span', 'dim', '$'), cap);
    const c = row('Most one job may cost', 'Jarvis stops a job when it reaches this. A big redesign can need $5 to $20. It also counts towards the monthly limit.', money);
    cap.addEventListener('change', () => { const v = Number(cap.value); if (v >= 0.5 && v <= 25) save({ siteDollars: v }, c.saved); });
    const mins = el('input'); mins.type = 'number'; mins.min = '5'; mins.max = '60'; mins.step = '1';
    mins.value = String(s.siteMinutes); mins.setAttribute('aria-label', 'Longest one website job may run, in minutes');
    const mbox = el('span', 'smoney'); mbox.append(mins, el('span', 'dim', ' min'));
    const m = row('Longest one job may run', 'Jarvis stops a job after this many minutes.', mbox);
    mins.addEventListener('change', () => { const v = Number(mins.value); if (Number.isInteger(v) && v >= 5 && v <= 60) save({ siteMinutes: v }, m.saved); });
    // The limit for one "check my site".
    const ccap = el('input'); ccap.type = 'number'; ccap.min = '0.1'; ccap.max = '5'; ccap.step = '0.1';
    ccap.value = String(s.siteCheckDollars ?? 1); ccap.setAttribute('aria-label', 'Most one website check may cost, in dollars');
    const cmoney = el('span', 'smoney'); cmoney.append(el('span', 'dim', '$'), ccap);
    const cc = row('Most one check may cost', 'A check of a site (“check my site”) usually costs a few cents. Jarvis stops reading pages when it reaches this.', cmoney);
    ccap.addEventListener('change', () => { const v = Number(ccap.value); if (v >= 0.1 && v <= 5) save({ siteCheckDollars: v }, cc.saved); });
    box.append(c.r, m.r, cc.r);
    wrap.appendChild(box);
    return wrap;
  }

  /** Agents Jarvis sends on big jobs (server/agents/): the most one job may cost, run for and search. */
  function agentLimits(s) {
    const wrap = el('section', 'agents');
    wrap.appendChild(el('h2', 'mgroup', 'Agents'));
    const list = el('div', 'mlist');
    const number = (value, min, max, step, label) => {
      const i = el('input'); i.type = 'number'; i.min = String(min); i.max = String(max); i.step = String(step);
      i.value = String(value); i.setAttribute('aria-label', label);
      return i;
    };
    const cap = number(s.agentDollars ?? 0.5, 0.1, 5, 0.1, 'Most one agent job may cost, in dollars');
    const money = el('span', 'smoney'); money.append(el('span', 'dim', '$'), cap);
    const c = row('Most one job may cost', 'When it gets close, the agent finishes with what it has; at the limit Jarvis stops it. It also counts towards the monthly limit.', money);
    cap.addEventListener('change', () => { const v = Number(cap.value); if (v >= 0.1 && v <= 5) save({ agentDollars: v }, c.saved); });
    const mins = number(s.agentMinutes ?? 10, 1, 30, 1, 'Longest one agent job may run, in minutes');
    const mbox = el('span', 'smoney'); mbox.append(mins, el('span', 'dim', ' min'));
    const m = row('Longest one job may run', 'Jarvis stops an agent after this many minutes.', mbox);
    mins.addEventListener('change', () => { const v = Number(mins.value); if (Number.isInteger(v) && v >= 1 && v <= 30) save({ agentMinutes: v }, m.saved); });
    const searches = number(s.agentSearches ?? 20, 1, 100, 1, 'Most web searches in one agent job');
    const sbox = el('span', 'smoney'); sbox.append(searches);
    const w = row('Most web searches in one job', 'Each search costs about 1 cent.', sbox);
    searches.addEventListener('change', () => { const v = Number(searches.value); if (Number.isInteger(v) && v >= 1 && v <= 100) save({ agentSearches: v }, w.saved); });
    list.append(c.r, m.r, w.r);
    wrap.appendChild(list);
    return wrap;
  }

  /** Spending this month (settings.html, AC-44 to AC-48). The numbers are the server's estimate. */
  function spending(v) {
    const wrap = el('section', 'spend');
    wrap.id = 'setSpending';
    wrap.appendChild(el('h2', 'mgroup', `Spending this month (${v.month})`));
    const list = el('div', 'mlist');

    // The total, the bar (tick at 80%, the percentage written), and Change limit.
    const top = el('div', 'mrow');
    const box = el('div', 'grow');
    const big = el('div', 'sbig');
    big.append(el('span', 'samount', money(v.total)), el('span', 'dim', `of ${money(v.limit)} limit`));
    if (!editLimit) big.appendChild(button('Change limit', 'btn xs', () => { editLimit = true; render(last); }));
    box.appendChild(big);
    const bar = el('div', `sbar ${v.state === 'paused' ? 'paused' : v.state === 'warning' ? 'warn' : ''}`);
    bar.setAttribute('aria-hidden', 'true');
    const fill = el('i'); fill.style.width = `${Math.min(100, v.percent)}%`;
    bar.append(fill, el('b'));
    box.appendChild(bar);
    const line = el('div', 'sline small');
    line.append(el('span', '', `${v.percent}% used`), el('span', 'dim', `Warning at 80% (${money(v.warnAt)})`), el('span', 'dim', `Resets on ${v.resetsOn}`));
    box.appendChild(line);
    box.appendChild(el('div', 'meta', `Claude (Jarvis’s brain): ${money(v.claude)} · Voice (speaking and listening): ${money(v.voice)}`));
    if (v.state === 'paused') box.appendChild(el('div', 'small amberline', 'Monthly limit reached. Paid requests are paused; reminders, Memory and Activity still work.'));
    if (v.overrideAt) box.appendChild(el('div', 'small amberline', overrideText(v.overrideAt)));
    if (editLimit) box.appendChild(limitEditor(v));
    top.appendChild(box);
    list.appendChild(top);

    // The voice prices depend on the owner's plan: defaults the owner can change.
    const d = v.defaults || {};
    const checked = d.checked ? ` (checked ${new Date(d.checked).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })})` : '';
    list.append(
      priceRow('Voice price (ElevenLabs)', 'per 1,000 characters spoken', 'voicePer1kChars', v.voicePer1kChars,
        `Default estimate: ${money(d.voicePer1kChars)}, ElevenLabs’ list price for its Flash voices${checked}. Change it to match your plan.`),
      priceRow('Listening price (Deepgram)', 'per minute of listening', 'listenPerMinute', v.listenPerMinute,
        `Default estimate: ${money(d.listenPerMinute)}, Deepgram’s pay-as-you-go price for Flux${checked}. Change it to match your plan.`),
    );

    // Safety cap (AC-47): read only, with the real number.
    if (v.safetyCap) {
      const cap = row('Safety cap per request', safetyCapText(v.safetyCap), el('b', '', `${v.safetyCap} steps`));
      list.appendChild(cap.r);
    }

    // Extra safety net (AC-48): plain steps for the Anthropic Console.
    const net = el('div', 'mrow');
    const netBox = el('div', 'grow');
    netBox.appendChild(el('div', 'sname', 'Extra safety net'));
    netBox.appendChild(el('div', 'meta', 'These are Jarvis’s own estimates. Also set a hard monthly limit in the Anthropic Console in case they’re wrong.'));
    if (showHow) {
      const ol = el('ol', 'small');
      for (const step of CONSOLE_STEPS) ol.appendChild(el('li', '', step));
      netBox.appendChild(ol);
    }
    net.appendChild(netBox);
    if (!showHow) net.appendChild(button('Show me how', 'btn xs', () => { showHow = true; render(last); }));
    list.appendChild(net);
    wrap.appendChild(list);
    return wrap;
  }

  /** "Change limit" open: $ [box] per month, Save limit / Cancel, and the error in plain words. */
  function limitEditor(v) {
    const ed = el('div', 'slimit');
    const label = el('label', '', 'Monthly limit for Claude and voice: $ ');
    const input = el('input'); input.type = 'number'; input.min = '1'; input.max = String(LIMIT_MAX); input.step = '1';
    input.value = String(v.limit); input.id = 'spendLimit';
    label.appendChild(input);
    const hint = el('div', 'meta', limitHint(v.limit, v.total));
    const err = el('div', 'small err'); err.setAttribute('role', 'alert');
    input.addEventListener('input', () => { const c = checkLimit(input.value); hint.textContent = c.error ? '' : limitHint(c.value, v.total); err.textContent = ''; });
    const saveIt = async () => {
      const c = checkLimit(input.value);
      if (c.error) { err.textContent = c.error; input.focus(); return; }
      const out = await api.set({ monthlyLimit: c.value });
      if (out.error) { err.textContent = out.field ? c.error : 'I couldn’t save that just now. Try again in a moment.'; return; }
      editLimit = false;
      onChange();
      if (out.spend) onSpend(out.spend);
      await refresh();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void saveIt(); } });
    ed.append(label, el('span', 'dim', 'per month'), button('Save limit', 'btn xs primary', saveIt), button('Cancel', 'btn xs', () => { editLimit = false; render(last); }));
    const all = el('div');
    all.append(ed, hint, err);
    setTimeout(() => { input.focus(); input.select(); }, 0);
    return all;
  }

  /** One voice price: saved straight away when it is a sensible number. */
  function priceRow(name, unit, key, value, hint) {
    const input = el('input'); input.type = 'number'; input.min = '0'; input.step = 'any'; input.value = String(value);
    input.setAttribute('aria-label', `${name}, dollars ${unit}`);
    const span = el('span', 'sprice'); span.append(el('span', 'dim', '$ '), input, el('span', 'dim small', ` ${unit}`));
    const r = row(name, hint, span);
    input.addEventListener('change', () => { if (input.value !== '') void save({ [key]: Number(input.value) }, r.saved); });
    return r.r;
  }

  /** Test mode only: move Jarvis's "now" (the server refuses this outside test mode). */
  function testClock(data) {
    const wrap = el('div', 'stest');
    wrap.appendChild(el('h2', 'mgroup', 'Test clock (test mode only)'));
    const list = el('div', 'mlist');
    const shown = new Date(data.now);
    const line = el('div', 'mrow');
    line.appendChild(el('span', 'grow', `Jarvis’s clock: ${shown.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${data.offsetMs ? ' (moved)' : ' (real time)'}`));
    const pick = el('input'); pick.type = 'datetime-local'; pick.setAttribute('aria-label', 'Set Jarvis’s clock to');
    const set = async (change) => { await api.clock(change); onChange(); await refresh(); };
    line.append(pick, button('Set', 'btn xs', () => { if (pick.value) set({ at: new Date(pick.value).getTime() }); }),
      button('+10 min', 'btn xs', () => set({ addMs: 10 * 60 * 1000 })), button('+1 hour', 'btn xs', () => set({ addMs: 60 * 60 * 1000 })),
      button('Real time', 'btn xs', () => set({ real: true })));
    list.appendChild(line);
    // Pretend an amount was spent this month, to try the chip, the 80% card and Paused (test mode only).
    const spendLine = el('div', 'mrow');
    spendLine.appendChild(el('span', 'grow', 'Test spend this month'));
    const pretend = async (dollars) => { const out = await api.testSpend(dollars); if (out.spend) onSpend(out.spend); onChange(); await refresh(); };
    for (const d of [0, 6.4, 16.1, 20]) spendLine.appendChild(button(money(d), 'btn xs', () => pretend(d)));
    list.appendChild(spendLine);
    wrap.appendChild(list);
    return wrap;
  }

  let last = null;
  async function refresh() {
    const out = await api.get();
    if (sites && !out.error) { const l = await sites.list(); out.sites = l.sites || []; }
    if (out.error) { content.textContent = ''; content.appendChild(el('p', 'err', 'I couldn’t open Settings just now. Try again in a moment.')); return; }
    last = out;
    render(out);
    if (out.spend) onSpend(out.spend);
  }
  /** `limit: true` opens it with the limit box ready ("Raise the limit", "Change limit"). */
  async function openPage({ limit = false } = {}) {
    opener = document.activeElement;
    root.hidden = false;
    editLimit = limit;
    title.tabIndex = -1;
    title.focus();
    await refresh();
  }
  function close() {
    root.hidden = true;
    opener?.focus?.();
    opener = null;
    onClose();
  }
  return { open: openPage, close, refresh: () => (root.hidden ? null : refresh()), get visible() { return !root.hidden; } };
}
