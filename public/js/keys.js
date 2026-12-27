// Keyboard shortcuts (design-notes.md, Accessibility; AC-6, AC-54):
//   Space  talk / end; while Jarvis speaks, interrupt it (wherever focus is, except while typing)
//   Esc    stop Jarvis and end the conversation
//   C      cycle the chat panel (Open, Caption, Hidden)
//   /      open the chat and put the cursor in the type box
//   T B R M A ,   open (or, pressed again, close) Today, Business, Reminders, Memory, Activity, Settings in the side sheet
//   ?      show or hide the keyboard shortcuts
// These work while the side sheet is open too, except while the owner is typing in a box.
// Kept separate from app.js so the real handler can be tested in Node (tests/keys.test.js).

function isTyping(el) {
  if (!el) return false;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || !!el.isContentEditable;
}

// The side sheet's pages and their keys (docs/design/ux-journeys.html, "Controls bar").
export const PAGE_KEYS = Object.freeze({ t: 'today', b: 'business', r: 'reminders', m: 'memory', a: 'activity', ',': 'settings' });
/** Which page a key opens, or null. Letters either case. */
export const pageForKey = (key) => PAGE_KEYS[String(key || '').toLowerCase()] || null;

/**
 * @param doc        the page's document (for activeElement)
 * @param blocked    () => true while a full-window screen is up (setup, "Jarvis has stopped")
 * @param controller the conversation controller (toggleTalk, stop, interruptible)
 * @param ui         cycleMode(), setMode(mode, opts)
 * @param prime      () => unlock audio (needs a key press or click)
 * @param pages      { toggle(name) }: the side sheet (optional)
 * @param help       { toggle(), close(), visible }: the keyboard shortcuts sheet (optional)
 * @returns { keydown, keyup } listeners
 */
export function createKeyHandler({ doc, blocked, controller, ui, prime = () => {}, pages = null, help = null }) {
  let swallowSpaceUp = false;   // we used this Space press, so the focused button must not get it

  function keydown(e) {
    if (blocked()) return;
    const el = doc.activeElement;
    const tag = el ? el.tagName : '';
    const typing = isTyping(el);

    if (e.key === 'Escape') {
      if (help?.visible) { help.close(); return; }   // Esc closes the shortcuts first, and only that
      if (typing) el.blur();
      controller()?.stop();
      return;
    }
    // While the owner is typing, every key (Space included) is just typing.
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;

    if (e.key === ' ') {
      const c = controller();
      // While Jarvis speaks, Space always interrupts (AC-6), even if a button has focus:
      // the button must not be pressed as well.
      if (c && c.interruptible) {
        e.preventDefault();
        swallowSpaceUp = true;
        if (!e.repeat) { prime(); c.toggleTalk({ key: true }); }
        return;
      }
      // Otherwise a focused button, link or menu keeps its normal Space behaviour (keyboard access).
      if (tag === 'BUTTON' || tag === 'A' || tag === 'SELECT') return;
      e.preventDefault();
      if (!e.repeat) { prime(); c?.toggleTalk({ key: true }); }
      return;
    }
    if (e.repeat) return;
    if (tag === 'SELECT') return;                    // letters pick an item in the model menu
    if (e.key === 'c' || e.key === 'C') { ui.cycleMode(); return; }
    if (e.key === '/') { e.preventDefault(); ui.setMode('open', { focusInput: true }); return; }
    if (e.key === '?' && help) { e.preventDefault(); help.toggle(); return; }
    const page = pageForKey(e.key);
    if (page && pages) { e.preventDefault(); pages.toggle(page); }
  }

  function keyup(e) {
    // A button is "clicked" by Space on key release, so the release is swallowed too.
    if (e.key === ' ' && swallowSpaceUp) { e.preventDefault(); swallowSpaceUp = false; }
  }

  return { keydown, keyup };
}
