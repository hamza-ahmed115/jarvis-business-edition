// One side sheet for all pages (docs/design/ux-journeys.html, "One side sheet for all pages"): Today,
// Business (Business Edition), Reminders, Memory, Activity and Settings are tabs in a sheet about 600 px wide on the right. The orb
// and HUD move left and keep working (stage.js lays them out in what is left), so the owner can still talk,
// and the shortcuts still work. Esc, ×, or the page's own key closes it.
//
// Each page keeps its own code and contents (their redesign comes later); this only shows one at a
// time. It follows the pages' own `hidden` state, so a page that closes itself (Esc, Close) closes
// the sheet too.

import { todayPanel } from './hud-data.js';

export const PAGES = Object.freeze(['today', 'business', 'reminders', 'memory', 'activity', 'settings']);

/** What a page key does: close the sheet if that page is showing, otherwise show that page. */
export const toggleAction = (current, name) => (current === name ? 'close' : 'open');

/**
 * @param root     the sheet (#side)
 * @param pages    { today, business, reminders, memory, activity, settings }: each { open(opts), close(), visible }
 * @param stage    stage.js (layout({ sheet }))
 * @param onChange (name | null) => {}, after the sheet opens, switches page or closes
 */
export function createSideSheet({ root, pages, stage, onChange = () => {}, doc = document }) {
  let current = null;
  const pageRoot = (name) => doc.getElementById(name);

  function open(name, opts) {
    if (!pages[name]) return;
    const before = current;
    current = name;
    if (before && before !== name && pages[before].visible) pages[before].close();
    if (!pages[name].visible || opts) pages[name].open(opts);
    // Talking and the page keys keep working while the sheet is open, so a page that puts the cursor in
    // its search box on opening gives focus to the sheet's body instead (Space talks; one Tab reaches the
    // box). A page opened for a purpose (opts, e.g. the spending limit) keeps the focus it chose.
    if (!opts && isTyping(doc.activeElement) && root.contains(doc.activeElement)) {
      const body = root.querySelector('.sbody');
      if (body) { body.tabIndex = -1; body.focus({ preventScroll: true }); }
    }
    sync();
  }
  const isTyping = (el) => !!el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['button', 'checkbox', 'radio'].includes(el.type)));
  function close() { if (current && pages[current].visible) pages[current].close(); sync(); }
  function toggle(name) { if (toggleAction(visibleName(), name) === 'close') close(); else open(name); }
  const visibleName = () => PAGES.find((n) => pages[n]?.visible) || null;

  let shown = null;
  function sync() {
    const name = visibleName();
    current = name;
    for (const b of doc.querySelectorAll('[data-page]')) {
      const on = b.dataset.page === name;
      if (b.getAttribute('role') === 'tab') b.setAttribute('aria-selected', String(on));
      else b.setAttribute('aria-pressed', String(on));
    }
    if (name === shown) return;
    const wasOpen = !!shown;
    shown = name;
    if (!!name !== wasOpen) stage.layout({ sheet: !!name });
    onChange(name);
  }
  // A page that opens or closes itself (its Esc, its Close button, a link that opens it) moves the sheet too.
  const watch = new MutationObserver(sync);
  for (const n of PAGES) { const r = pageRoot(n); if (r) watch.observe(r, { attributes: true, attributeFilter: ['hidden'] }); }

  root.querySelector('#sideClose')?.addEventListener('click', () => close());
  for (const b of doc.querySelectorAll('[data-page]')) b.addEventListener('click', () => (b.getAttribute('role') === 'tab' ? open(b.dataset.page) : toggle(b.dataset.page)));
  // After a mouse click, a button in the sheet or bar mustn't keep focus: Space would press it again
  // instead of talking. (Keyboard users, detail 0, keep their place.)
  doc.addEventListener('click', (e) => {
    const b = e.target.closest?.('button');
    if (e.detail > 0 && b && (root.contains(b) || b.dataset.page) && doc.activeElement === b) b.blur();
  });

  return { open, close, toggle, get current() { return current; }, get visible() { return !!visibleName(); } };
}

// ---------------------------------------------------------------- the Today tab
// Until the full Today page arrives (redesign step 3), it shows the date and the same rows as the HUD's
// Today panel: the next meeting, free time, important unread with up to 3 senders (names only when
// Settings allows), reminder times and counts. Never reminder text, email subjects or text.

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

/**
 * @param root     #today
 * @param getData  () => { hud, calendar } (js/hud-info.js), or nulls before the first look
 */
export function createTodayPage({ root, getData, onClose = () => {} }) {
  let opener = null;
  const sheet = el('div', 'sheet ticks todaypage');
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-labelledby', 'todayTitle');
  const head = el('div', 'mhead');
  const title = el('h1', '', 'Today'); title.id = 'todayTitle';
  head.append(title);
  const lead = el('p', 'lead');
  const list = el('div', 'mlist');
  const foot = el('p', 'foot', 'From your main Google calendar and important unread email. For the details, ask Jarvis “what’s on today?” or “anything important in my email?”.');
  sheet.append(head, lead, list, foot);
  root.appendChild(sheet);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || root.hidden) return;
    e.stopPropagation();
    close();
  }, true);

  function render() {
    const now = Date.now();
    const { hud, calendar } = getData();
    lead.textContent = new Date(now).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
    list.textContent = '';
    if (!hud) { list.appendChild(el('div', 'mrow', 'I couldn’t check just now. Try again in a moment.')); return; }
    for (const r of todayPanel({ now, reminders: hud.reminders, calendar: calendar || {} }).rows) {
      // long: which side may wrap; the other keeps its width, so a long value never squeezes the label (BUG-97)
      const row = el('div', ['mrow', r.warn && 'amberline', r.long === 'value' && 'longval'].filter(Boolean).join(' '));
      row.append(el('span', 'grow', r.label), el('span', 'num', r.value));
      list.appendChild(row);
    }
  }

  function open() {
    opener = document.activeElement;
    root.hidden = false;
    render();
    title.tabIndex = -1;
    title.focus();
  }
  function close() {
    root.hidden = true;
    opener?.focus?.();
    opener = null;
    onClose();
  }
  return { open, close, refresh: () => { if (!root.hidden) render(); }, get visible() { return !root.hidden; } };
}
