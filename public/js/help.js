// Help that is always one move away (docs/design/ux-journeys.html, "Controls bar, shortcuts and first
// tips"): the keyboard shortcuts sheet (? or the ? button), and three first-time tips shown once after
// setup (remembered in Chrome on this Mac). The corner hint is plain HTML in index.html.

export const TIPS_KEY = 'jarvis.tipsSeen';

// Each tip: [title, line, where it points]. {Space}, {Esc} and {?} show as keys.
export const TIPS = Object.freeze([
  ['Press {Space} and just talk', 'Talk over Jarvis any time to interrupt. Press {Esc} to stop.', 'orb'],
  ['Your controls are at the top', 'Talk, voice and your pages. Chat size, the model and extra panels are under More.', 'top'],
  ['Press {?} any time', 'It lists every keyboard shortcut.', 'corner'],
]);

/** Shown once: not if they've been seen (or skipped) before. */
export const tipsDue = (settings) => settings.get(TIPS_KEY, '0') !== '1';

/** "Press {Space} and…" -> ['Press ', { key: 'Space' }, ' and…'] */
export function keyParts(text) {
  return String(text).split(/(\{[^}]+\})/).filter(Boolean).map((p) => (/^\{.+\}$/.test(p) ? { key: p.slice(1, -1) } : p));
}

/**
 * @param doc       the page's document
 * @param settings  chat-mode.js settings
 * @param wakeBar   () => {}: shows the controls bar (tip 2 points at it)
 */
export function createHelp({ doc = document, settings, wakeBar = () => {} }) {
  const $ = (id) => doc.getElementById(id);
  const sheet = $('keyHelp'), tip = $('tip');
  let opener = null;

  function show(on) {
    if (on === !sheet.hidden) return;
    if (on) opener = doc.activeElement;
    sheet.hidden = !on;
    if (on) $('keyHelpClose').focus({ preventScroll: true });
    else if (opener && opener !== doc.body) { opener.focus?.(); opener = null; }
    else doc.activeElement?.blur?.();       // so Space talks again
  }
  $('keyHelpClose').addEventListener('click', () => show(false));
  $('helpBtn').addEventListener('click', () => show(sheet.hidden));
  // Esc closes it before anything else (a page in the side sheet, or stopping Jarvis).
  doc.defaultView?.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) { e.stopPropagation(); show(false); } }, true);
  // A click anywhere else closes it.
  doc.addEventListener('pointerdown', (e) => { if (!sheet.hidden && !sheet.contains(e.target) && !$('helpBtn').contains(e.target)) show(false); });

  // ---- first-time tips
  const fill = (box, text) => {
    for (const p of keyParts(text)) box.append(typeof p === 'string' ? p : Object.assign(doc.createElement('kbd'), { textContent: p.key }));
  };
  function showTip(n) {
    if (n >= TIPS.length) { tip.hidden = true; return; }
    const [title, line, at] = TIPS[n];
    tip.textContent = '';
    tip.dataset.at = at;
    const count = doc.createElement('div'); count.className = 'mono tipn'; count.textContent = `Tip ${n + 1} of ${TIPS.length}`;
    const h = doc.createElement('div'); h.className = 'tiph'; h.id = 'tipTitle'; fill(h, title);
    const p = doc.createElement('div'); p.className = 'small'; fill(p, line);
    const row = doc.createElement('div'); row.className = 'btns';
    const dots = doc.createElement('span'); dots.className = 'small tipdots'; dots.setAttribute('aria-hidden', 'true');
    dots.textContent = TIPS.map((_, i) => (i === n ? '●' : '○')).join(' ');
    const skip = Object.assign(doc.createElement('button'), { type: 'button', className: 'btn xs', textContent: 'Skip tips' });
    const next = Object.assign(doc.createElement('button'), { type: 'button', className: 'btn xs primary', textContent: n === TIPS.length - 1 ? 'Done' : 'Next' });
    skip.addEventListener('click', () => { tip.hidden = true; });
    next.addEventListener('click', (e) => { showTip(n + 1); if (e.detail > 0) next.blur(); });
    const sp = doc.createElement('span'); sp.className = 'spacer';
    row.append(dots, sp, skip, next);
    tip.append(count, h, p, row);
    tip.hidden = false;
    if (at === 'top') wakeBar();
  }

  return {
    get visible() { return !sheet.hidden; },
    toggle() { show(sheet.hidden); },
    close() { show(false); },
    /** After setup, the first time only. Remembered as soon as they show, so a reload doesn't repeat them. */
    maybeShowTips() {
      if (!tipsDue(settings)) return;
      settings.set(TIPS_KEY, '1');
      showTip(0);
    },
  };
}
