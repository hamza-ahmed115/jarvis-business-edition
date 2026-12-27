// The bar's More menu (chat size, model, extra panels, shortcuts) and the "Extra panels" choice.
// The main screen opens calm: the orb, Today, the chat and whatever needs an answer. Extra panels brings
// back Activity, the day dial, audio, health, last job, session and the status card (remembered in Chrome).

export const PANELS_KEY = 'jarvis.panels';
export const panelsMode = (settings) => (settings.get(PANELS_KEY, 'simple') === 'full' ? 'full' : 'simple');

/** @param onPanels  () => {} after the choice changes (the stage lays the window out again) */
export function connectMoreMenu({ doc = document, settings, onPanels = () => {} }) {
  const $ = (id) => doc.getElementById(id);
  const btn = $('moreBtn'), menu = $('moreMenu'), panels = $('panelsBtn');

  function show(on, { focus = false } = {}) {
    menu.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (focus) btn.focus();
  }
  btn.addEventListener('click', (e) => { show(menu.hidden); if (e.detail > 0) btn.blur(); });
  doc.addEventListener('pointerdown', (e) => { if (!menu.hidden && !menu.contains(e.target) && !btn.contains(e.target)) show(false); });
  // Esc closes the menu first, before it stops Jarvis or closes a page.
  doc.defaultView?.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || menu.hidden) return;
    e.stopPropagation();
    show(false, { focus: menu.contains(doc.activeElement) });
  }, true);
  $('helpBtn').addEventListener('click', () => show(false));

  function paint() {
    const mode = panelsMode(settings);
    doc.body.dataset.panels = mode;
    panels.textContent = `Extra panels: ${mode === 'full' ? 'on' : 'off'}`;
    panels.setAttribute('aria-pressed', String(mode === 'full'));
  }
  panels.addEventListener('click', (e) => {
    settings.set(PANELS_KEY, panelsMode(settings) === 'full' ? 'simple' : 'full');
    paint();
    onPanels();
    if (e.detail > 0) panels.blur();      // so Space talks again
  });
  paint();
  return { get open() { return !menu.hidden; } };
}
