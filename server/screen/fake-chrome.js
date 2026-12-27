// A pretend Chrome for tests and test mode (JARVIS_FAKE_BRAIN=1): it answers the same DevTools
// protocol calls the real one does, over the same kind of pipe, so server/screen/chrome-hands.js runs
// unchanged against it. It never starts a real browser, loads a web page or touches the Mac.
//
// It keeps a tiny pretend page (address, history, which kind of field has focus), sends the page
// events Chrome would (navigations, Jarvis's own input arriving in the page), and lets a test play
// The owner or a website: clicking in the window, opening a pop-up or a dialog, a download, a page that
// moves to another address by itself, closing the tab or quitting Chrome.
// Test mode writes what Jarvis did to business-data/test-mode/screen-actions.jsonl (typed text as a length only).

import fs from 'node:fs';

// A made-up page, so the approval card has something to show.
export const FAKE_PICTURE = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="713" viewBox="0 0 1280 713">
<rect width="1280" height="713" fill="#f4f1ea"/><rect width="1280" height="56" fill="#d9d4c7"/>
<text x="640" y="36" font-family="Helvetica" font-size="24" text-anchor="middle" fill="#333">Notes (made-up test page)</text>
<text x="80" y="160" font-family="Helvetica" font-size="44" fill="#222">Q1 ideas</text></svg>`).toString('base64');

export function createFakeChrome({ record = null, now = Date.now, url = 'about:blank', width = 1280, height = 713 } = {}) {
  const state = {
    launches: 0, alive: false, failLaunch: null, commands: [],
    targets: [], sessions: new Map(), binding: null, focused: 'none', dpr: 1,
    history: [], index: 0, fetch: false, worlds: [], chooser: false, viewport: { width, height, pageX: 0, pageY: 0 },
    paused: new Map(), nextId: 1, windowState: 'normal', holdWheel: false,
  };
  let send = () => {}, exit = () => {};
  const page = () => state.targets.find((t) => t.main);
  const write = (entry) => {
    if (record) try { fs.appendFileSync(record, JSON.stringify({ at: new Date(now()).toISOString(), ...entry }) + '\n'); } catch { /* test mode only */ }
  };
  const event = (method, params, sessionId) => setImmediate(() => { if (state.alive) send(JSON.stringify({ method, params, ...(sessionId ? { sessionId } : {}) })); });
  const sessionOf = (targetId) => [...state.sessions].find(([, t]) => t === targetId)?.[0];
  const pageEvent = (method, params) => { const t = page(); if (t) event(method, params, sessionOf(t.targetId)); };
  const pageInput = (type) => { if (state.binding) pageEvent('Runtime.bindingCalled', { name: state.binding, payload: type }); };

  function newPage(u = 'about:blank', main = false) {
    const t = { targetId: `T${state.nextId++}`, type: 'page', url: u, main };
    state.targets.push(t);
    return t;
  }

  /** A top-frame load: checked by Jarvis's Fetch guard first when that is on. */
  async function load(u) {
    if (state.fetch) {
      const requestId = `R${state.nextId++}`;
      const verdict = new Promise((resolve) => state.paused.set(requestId, resolve));
      pageEvent('Fetch.requestPaused', { requestId, frameId: page().targetId, resourceType: 'Document', request: { url: u } });
      if (await verdict === 'fail') return { errorText: 'net::ERR_ABORTED' };
    }
    commit(u);
    return { loaderId: `L${state.nextId++}` };
  }
  function commit(u) {
    state.history = state.history.slice(0, state.index + 1);
    state.history.push({ id: state.nextId++, url: u });
    state.index = state.history.length - 1;
    page().url = u;
    pageEvent('Page.frameNavigated', { frame: { id: page().targetId, url: u } });
    pageEvent('Page.loadEventFired', {});
  }

  const handlers = {
    'Browser.getVersion': () => ({ product: 'FakeChrome/1' }),
    'Browser.setDownloadBehavior': () => ({}),
    'Browser.close': () => { setImmediate(() => quit()); return {}; },
    'Target.setDiscoverTargets': () => ({}),
    'Target.getTargets': () => ({ targetInfos: state.targets.map(({ targetId, type, url: u }) => ({ targetId, type, url: u })) }),
    'Target.createTarget': (p) => { const t = newPage(p.url, !page()); return { targetId: t.targetId }; },
    'Target.attachToTarget': (p) => {
      const t = state.targets.find((x) => x.targetId === p.targetId);
      if (!t) throw { code: -32000, message: 'No target' };
      t.main = true;
      const sessionId = `S${state.nextId++}`;
      state.sessions.set(sessionId, t.targetId);
      return { sessionId };
    },
    'Target.activateTarget': () => ({}),
    'Browser.getWindowForTarget': () => ({ windowId: 1, bounds: { windowState: state.windowState } }),
    'Browser.setWindowBounds': (p) => { state.windowState = p.bounds.windowState; return {}; },
    'Target.closeTarget': (p) => { closeTarget(p.targetId); return { success: true }; },
    'Page.enable': () => ({}),
    'Page.bringToFront': () => ({}),
    'Page.addScriptToEvaluateOnNewDocument': () => ({ identifier: '1' }),
    'Page.setInterceptFileChooserDialog': (p) => { state.chooser = !!p.enabled; return {}; },
    'Page.getLayoutMetrics': () => ({
      cssVisualViewport: { clientWidth: state.viewport.width, clientHeight: state.viewport.height, pageX: state.viewport.pageX, pageY: state.viewport.pageY },
      visualViewport: { clientWidth: state.viewport.width * state.dpr, clientHeight: state.viewport.height * state.dpr },
    }),
    'Page.createIsolatedWorld': (p) => { state.worlds.push(p.worldName); return { executionContextId: 77 }; },
    'Page.getNavigationHistory': () => ({ currentIndex: state.index, entries: state.history }),
    'Page.navigate': (p) => { write({ navigate: hostOf(p.url) }); return load(p.url); },
    'Page.navigateToHistoryEntry': (p) => {
      // Like the back-forward cache: no new request, so no Fetch check (the navigation event is the backstop).
      const i = state.history.findIndex((e) => e.id === p.entryId);
      if (i < 0) throw { code: -32000, message: 'No entry' };
      state.index = i;
      page().url = state.history[i].url;
      pageEvent('Page.frameNavigated', { frame: { id: page().targetId, url: page().url } });
      pageEvent('Page.loadEventFired', {});
      return {};
    },
    'Page.captureScreenshot': (p) => { write({ screenshot: true }); state.lastClip = p.clip; return { data: FAKE_PICTURE }; },
    'Page.handleJavaScriptDialog': (p) => { state.dialogAnswer = p.accept; return {}; },
    'Runtime.enable': () => ({}),
    'Runtime.addBinding': (p) => { state.binding = p.name; return {}; },
    'Runtime.evaluate': (p) => {
      if (String(p.expression).includes('jarvis:focus')) {
        // Like the real script: a string for no field, another site's frame or a remembered password
        // field; otherwise the element, which Chrome then describes.
        if (['none', 'unknown'].includes(state.focused) || state.focused === 'toggled') return { result: { type: 'string', value: state.focused === 'toggled' ? 'secure' : state.focused } };
        return { result: { type: 'object', objectId: 'FOCUSED' } };
      }
      return { result: { type: 'undefined' } };
    },
    'DOM.describeNode': () => ({ node: FIELDS[state.focused] || FIELDS.plain }),
    'Runtime.releaseObject': () => ({}),
    'Fetch.enable': () => { state.fetch = true; return {}; },
    'Fetch.disable': () => { state.fetch = false; return {}; },
    'Fetch.continueRequest': (p) => { state.paused.get(p.requestId)?.('continue'); state.paused.delete(p.requestId); return {}; },
    'Fetch.failRequest': (p) => { state.paused.get(p.requestId)?.('fail'); state.paused.delete(p.requestId); return {}; },
    'Input.dispatchMouseEvent': (p) => {
      write({ input: p.type, x: Math.round(p.x), y: Math.round(p.y), ...(p.button && p.button !== 'none' ? { button: p.button } : {}) });
      if (p.type === 'mousePressed') pageInput('mousedown');
      if (p.type === 'mouseWheel') {
        // Like a real window that isn't being drawn: no answer, and the scroll arrives later (a test sends it).
        if (state.holdWheel) return new Promise(() => {});
        pageInput('wheel');
      }
      return {};
    },
    'Input.dispatchKeyEvent': (p) => {
      write({ input: p.type, key: p.key, ...(p.modifiers ? { modifiers: p.modifiers } : {}) });
      if (p.type === 'keyDown' || p.type === 'rawKeyDown') pageInput('keydown');
      return {};
    },
    'Input.insertText': (p) => { write({ input: 'insertText', text: `(${String(p.text).length} characters)` }); return {}; },
  };

  function closeTarget(targetId) {
    const t = state.targets.find((x) => x.targetId === targetId);
    if (!t) return;
    state.targets = state.targets.filter((x) => x !== t);
    for (const [s, id] of state.sessions) if (id === targetId) state.sessions.delete(s);
    event('Target.targetDestroyed', { targetId });
  }

  function quit() {
    if (!state.alive) return;
    state.alive = false;
    state.targets = []; state.sessions.clear(); state.binding = null;
    setImmediate(() => exit(0));
  }

  async function handle(text) {
    const msg = JSON.parse(text);
    state.commands.push({ method: msg.method, params: msg.params, sessionId: msg.sessionId });
    const fn = handlers[msg.method];
    let reply;
    try {
      reply = fn ? { id: msg.id, result: await fn(msg.params || {}) } : { id: msg.id, error: { code: -32601, message: `'${msg.method}' wasn't found` } };
    } catch (e) {
      reply = { id: msg.id, error: { code: e.code ?? -32000, message: String(e.message || 'error') } };
    }
    if (state.alive) send(JSON.stringify(reply));
  }

  return {
    state,

    /** Use as createChromeHands({ launch: chrome.launch }). */
    launch() {
      state.launches += 1;
      if (state.failLaunch === 'missing') throw Object.assign(new Error('missing'), { code: 'CHROME_MISSING' });
      state.alive = true;
      state.targets = []; state.sessions.clear(); state.binding = null; state.fetch = false;
      state.history = [{ id: state.nextId++, url }]; state.index = 0;
      newPage(url, true);
      if (state.failLaunch === 'locked') setImmediate(() => quit());    // another Chrome has the profile: this one hands over and exits
      return {
        send: (t) => { if (state.alive && !state.failLaunch) void handle(t); },
        onMessage: (fn) => { send = fn; },
        onExit: (fn) => { exit = fn; },
        kill: () => quit(),
      };
    },

    // ---- a test plays the owner or a website
    /** The owner clicks, presses a key or scrolls in the window (input Jarvis didn't send). */
    ownerInput(type = 'mousedown') { pageInput(type); },
    /** The page's keyboard focus is in a field of this kind: 'secure' | 'plain' | 'none' | 'unknown'. */
    focus(kind) { state.focused = kind; },
    /** The page moves to another address by itself (a link, a script, a redirect). */
    async pageGoesTo(u) { return load(u); },
    /** The page opens a new tab or pop-up. */
    popup(u = '') {
      const t = newPage(u);
      event('Target.targetCreated', { targetInfo: { targetId: t.targetId, type: 'page', url: u } });
      return t.targetId;
    },
    dialog(type = 'confirm', message = 'Are you sure?') { pageEvent('Page.javascriptDialogOpening', { type, message, url: page()?.url }); },
    fileChooser() { if (state.chooser) pageEvent('Page.fileChooserOpened', { frameId: page()?.targetId, mode: 'selectSingle' }); },
    download() { event('Browser.downloadWillBegin', { frameId: page()?.targetId, guid: 'g', url: 'https://example.com/file.zip', suggestedFilename: 'file.zip' }); },
    closeTab() { const t = page(); if (t) closeTarget(t.targetId); },
    quit,
  };
}

// How Chrome describes the focused element, by kind (DOM.describeNode).
const FIELDS = {
  secure: { nodeName: 'INPUT', backendNodeId: 5, attributes: ['type', 'password', 'id', 'p'] },
  plain: { nodeName: 'INPUT', backendNodeId: 6, attributes: ['type', 'text', 'name', 'title'] },
  card: { nodeName: 'INPUT', backendNodeId: 7, attributes: ['name', 'cardnumber', 'placeholder', 'Card number'] },
  'closed-shadow': { nodeName: 'DIV', backendNodeId: 8, attributes: ['id', 'h'], shadowRoots: [{ nodeName: '#document-fragment', shadowRootType: 'closed' }] },
};

function hostOf(u) { try { return new URL(u).hostname; } catch { return ''; } }
