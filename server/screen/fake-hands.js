// A stand-in for the hands (server/screen/chrome-hands.js) for tests of the screen task loop: a fixed
// made-up page whose address a test can set, and every action only written down in `actions`.
// It never starts a browser, takes a real screenshot or sends real input. (The hands themselves are
// tested against a pretend Chrome, server/screen/fake-chrome.js; test mode uses that one too.)

import { FAKE_PICTURE } from './fake-chrome.js';

export function createFakeScreenHands({ url = 'https://www.notion.so/', start = { ok: true }, width = 1280, height = 713 } = {}) {
  let cursor = [640, 356];
  const actions = [];
  const page = { url, history: ['about:blank', url], events: [], tookOver: false };
  return {
    real: false,
    mediaType: 'image/svg+xml',
    actions,
    page,
    permissions: async () => ({ ...start }),
    begin: async ({ guard } = {}) => { actions.push({ begin: true }); page.guard = guard; },
    finish: async () => { actions.push({ finish: true }); },
    watch: () => { page.tookOver = false; },
    display: async () => ({ width, height }),
    probe: async () => ({ url: page.url, secureField: false, tookOver: page.tookOver, events: page.events.splice(0), cursor: [...cursor] }),
    async act(step) {
      if (step.point) cursor = [...step.point];
      actions.push({ step: { ...step, ...(step.text ? { text: `(${step.text.length} characters)` } : {}) } });
      return { cursor: [...cursor] };
    },
    async navigate(u) {
      actions.push({ navigate: u });
      if (page.guard?.(u)) { page.events.push({ kind: 'blocked-nav', url: u }); return { ok: false, blocked: true }; }
      page.history.push(u);
      page.url = u;
      page.events.push({ kind: 'navigated', url: u });
      return { ok: true };
    },
    previousUrl: async () => page.history.at(-2) || '',
    async back() {
      if (page.history.length < 2) return { ok: false };
      page.history.pop();
      page.url = page.history.at(-1);
      page.events.push({ kind: 'navigated', url: page.url });
      actions.push({ back: true });
      return { ok: true };
    },
    async screenshot() { actions.push({ screenshot: true }); return FAKE_PICTURE; },
    async notify(text) { actions.push({ notify: text }); },
    open: async () => ({ ...start }),
    close: async () => {},
  };
}
