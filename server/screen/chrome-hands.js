// Screen tasks' "hands" in Jarvis's own Chrome window (docs/browser-control-plan.md).
//
// Jarvis starts a separate Chrome ("Jarvis Chrome", its own profile in business-data/jarvis-chrome) and drives
// it over the Chrome DevTools Protocol through a private pipe: `--remote-debugging-pipe`, with no
// network port, so no other program on the Mac can connect to it. The owner's normal Chrome, its profile
// and every other app are never touched. No macOS permission is needed.
//
// What Claude sees is only that window's page (Page.captureScreenshot). Clicks, keys and scrolling
// are Input.dispatch* events into the page. The page address and password fields are read straight
// from the page. During a task:
//   - The owner clicking, typing or scrolling in the window stops the task ("you took over"): a small
//     script reports trusted input events through a Runtime binding; Jarvis's own events are told apart
//     because Jarvis expects exactly those (a token per event it sends, kept until 2 seconds after Chrome's answer).
//   - every top-frame page load is checked first (Fetch interception) with the guard the task gives,
//     and banking, payment and password-manager sites never load; any top-frame navigation is reported.
//   - downloads are denied, file choosers are intercepted (nothing opens), new tabs and pop-ups are
//     closed, and page dialogs (alert, confirm, leave page?) are cancelled, never accepted.
// Each of these is reported to the screen task (probe().events), which decides what to do.
//
// `launch()` returns a transport { send(text), onMessage(fn), onExit(fn), kill() }: the real one
// spawns Chrome (launchChrome below); tests and test mode pass a pretend Chrome (fake-chrome.js).

import fs from 'node:fs';
import { spawn as nodeSpawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { keyInfo } from './shared.js';
import { isWindows, forThisPlatform, windowsNotify } from '../windows.js';

export const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// Fits a MacBook (1512 x 982) with the menu bar and Dock.
export const WINDOW = { width: 1280, height: 800, x: 80, y: 60 };
const START_MS = 20000;          // Chrome's first start can be slow
const CALL_MS = 15000;           // one protocol call
const LOAD_MS = 10000;           // waiting for a page to load after go_to_page / back
const TOKEN_MS = 2000;           // how long one of Jarvis's own events is still expected after Chrome has answered
const LATE_WHEEL_MS = 30000;     // the same for a scroll Chrome never answered: it can still arrive with the next drawing
const POPUP_URL_MS = 1000;       // waiting for a new tab's address before closing it
const WHEEL_PX = 100;            // one scroll "click"

export const CHROME_LINES = {
  missing: 'I couldn’t find Google Chrome in your Applications folder. Jarvis’s browser needs it: install Chrome, then ask me again.',
  locked: 'I couldn’t open Jarvis’s browser. If a Jarvis Chrome window is already open, close it, then ask me again.',
  slow: 'Jarvis’s browser didn’t start in time. Please ask me again.',
  closed: 'Stopped: the Jarvis browser window was closed.',
};

/** An error the screen task can name plainly. */
function chromeError(code) { return Object.assign(new Error(code), { code }); }

// ---------------------------------------------------------------- the real Chrome, through a pipe

/**
 * Start Chrome with a private pipe (fd 3: Jarvis -> Chrome, fd 4: Chrome -> Jarvis, NUL-terminated
 * JSON). No shell, no port. `profileDir` is Jarvis's own profile, never the owner's normal one.
 */
export function launchChrome({ chromePath = CHROME_PATH, profileDir, extraArgs = [], spawn = nodeSpawn } = {}) {
  if (!profileDir) throw chromeError('NO_PROFILE');
  if (!fs.existsSync(chromePath)) throw chromeError('CHROME_MISSING');
  // Readable only by the owner's account: the profile keeps the owner's sign-ins for the sites the owner uses here.
  fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
  const args = [
    // Always muted: a page can never speak an answer to Jarvis's question into the microphone.
    '--remote-debugging-pipe', `--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', '--mute-audio',
    `--window-size=${WINDOW.width},${WINDOW.height}`, `--window-position=${WINDOW.x},${WINDOW.y}`,
    // Keep drawing when another window covers this one (usually Jarvis's own page). Otherwise Chrome holds
    // scrolls and mouse moves back until the next drawing, and the task stops (Windows trial 2, test 15).
    // The last one is Windows' own check for covered windows; other systems ignore it.
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-features=CalculateNativeWinOcclusion',
    ...extraArgs, 'about:blank',
  ];
  const child = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  const toChrome = child.stdio[3], fromChrome = child.stdio[4];
  let onMessage = () => {}, onExit = () => {};
  let buf = '';
  fromChrome.setEncoding('utf8');
  fromChrome.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\0')) >= 0) { const msg = buf.slice(0, i); buf = buf.slice(i + 1); onMessage(msg); }
  });
  fromChrome.on('error', () => {});
  toChrome.on('error', () => {});
  child.on('error', () => onExit('error'));
  child.on('exit', (code) => onExit(code));
  return {
    send(text) { toChrome.write(`${text}\0`); },
    onMessage(fn) { onMessage = fn; },
    onExit(fn) { onExit = fn; },
    kill() { try { child.kill('SIGTERM'); } catch { /* gone already */ } },
  };
}

// ---------------------------------------------------------------- the protocol client

/** Calls with replies, and events, over a transport. */
export function createCdp(transport, { callMs = CALL_MS } = {}) {
  let next = 1;
  let closed = false;
  const waiting = new Map();
  const listeners = new Set();
  transport.onMessage((text) => {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (msg.id != null && waiting.has(msg.id)) {
      const w = waiting.get(msg.id);
      waiting.delete(msg.id);
      clearTimeout(w.timer);
      if (msg.error) w.reject(Object.assign(new Error('protocol error'), { code: 'CDP_ERROR', cdp: msg.error.code, detail: String(msg.error.message || '').slice(0, 200) }));
      else w.resolve(msg.result || {});
    } else if (msg.method) {
      for (const fn of listeners) { try { fn(msg); } catch { /* one listener's mistake can't stop the others */ } }
    }
  });
  transport.onExit(() => {
    closed = true;
    for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(chromeError('CHROME_GONE')); }
    waiting.clear();
    for (const fn of listeners) { try { fn({ method: '__closed' }); } catch { /* ignore */ } }
  });
  return {
    get closed() { return closed; },
    send(method, params = {}, sessionId = undefined, ms = callMs) {
      if (closed) return Promise.reject(chromeError('CHROME_GONE'));
      const id = next++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting.delete(id); reject(chromeError('CDP_TIMEOUT')); }, ms);
        waiting.set(id, { resolve, reject, timer });
        try { transport.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); } catch { clearTimeout(timer); waiting.delete(id); reject(chromeError('CHROME_GONE')); }
      });
    },
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    kill() { closed = true; transport.kill(); },
  };
}

// ---------------------------------------------------------------- scripts that run in the page (fixed text)

// Jarvis's page scripts run in their own isolated world (WORLD): they share the page's elements but
// not its JavaScript, so a page can't change what they see or call their binding (BUG-74).
export const WORLD = 'jarvis';

/**
 * Runs in Jarvis's world at the start of every page (and once in the current page): reports trusted
 * clicks, key presses and scrolls to Jarvis, and remembers every field that has been a password field,
 * so a "show password" switch doesn't make it look plain. Only the binding name varies.
 */
const watchScript = (binding) => `(() => {
  if (window.__jarvisWatching) return;
  Object.defineProperty(window, '__jarvisWatching', { value: true });
  const send = window[${JSON.stringify(binding)}];
  if (typeof send !== 'function') return;
  for (const t of ['mousedown', 'keydown', 'wheel']) addEventListener(t, (e) => { if (e.isTrusted) send(t); }, { capture: true, passive: true });
  const seen = new WeakSet();
  Object.defineProperty(window, '__jarvisSeen', { value: seen });
  const mark = (el) => { if (el && el.tagName === 'INPUT' && String(el.type).toLowerCase() === 'password') seen.add(el); };
  const look = (root) => { mark(root); if (root.querySelectorAll) for (const el of root.querySelectorAll('input[type=password]')) seen.add(el); };
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === 'attributes') { if (String(r.oldValue).toLowerCase() === 'password') seen.add(r.target); mark(r.target); }
      else for (const n of r.addedNodes) if (n.nodeType === 1) look(n);
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['type'], attributeOldValue: true });
  if (document.documentElement) look(document.documentElement);
})()`;

/**
 * Runs in Jarvis's world: the element that has the keyboard (through open shadow roots and same-site
 * frames), or 'none', 'unknown' (inside another site's frame) or 'secure' (it has been a password field).
 * Its attributes are then read by Chrome itself (DOM.describeNode), not by page JavaScript.
 */
export const FOCUS_SCRIPT = `/*jarvis:focus*/(() => {
  let el = document.activeElement;
  let seen = window.__jarvisSeen;
  for (let i = 0; i < 20 && el; i++) {
    if (el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
    if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
      let d = null;
      try { d = el.contentDocument; } catch (e) { d = null; }
      if (!d) return 'unknown';
      try { seen = el.contentWindow.__jarvisSeen; } catch (e) { seen = undefined; }
      el = d.activeElement;
      continue;
    }
    break;
  }
  if (!el || el === document.body || el === document.documentElement) return 'none';
  if (seen && seen.has(el)) return 'secure';
  return el;
})()`;

// What marks a field as secret: a password type, these autocomplete words, or (for fields switched to
// "show password", or card forms without autocomplete) a name, id, label or placeholder like these.
const SECRET_AUTOCOMPLETE = /(^|\s)(cc-[a-z-]+|one-time-code|current-password|new-password)(\s|$)/i;
const SECRET_NAME = /passw|passcode|passphrase|pwd|\bpin\b|\botp\b|one.?time|\bcvc\b|\bcvv\b|\bcsc\b|security.?code|card.?num|cc.?num/i;

/** A focused node as Chrome describes it -> 'secure' | 'plain' | 'unknown' | 'none'. */
export function fieldKind(node) {
  if (!node) return 'unknown';
  if ((node.shadowRoots || []).some((r) => r.shadowRootType === 'closed')) return 'unknown';   // can't see inside
  const attrs = new Map();
  for (let i = 0; i + 1 < (node.attributes || []).length; i += 2) attrs.set(String(node.attributes[i]).toLowerCase(), String(node.attributes[i + 1]));
  const name = String(node.nodeName || '').toUpperCase();
  if (name === 'BODY' || name === 'HTML') return 'none';
  if (name === 'INPUT' && (attrs.get('type') || '').toLowerCase() === 'password') return 'secure';
  if (SECRET_AUTOCOMPLETE.test(attrs.get('autocomplete') || '')) return 'secure';
  if (name === 'INPUT' || name === 'TEXTAREA' || attrs.has('contenteditable')) {
    const words = ['name', 'id', 'aria-label', 'placeholder'].map((k) => attrs.get(k) || '').join(' ');
    if (SECRET_NAME.test(words)) return 'secure';
  }
  return 'plain';
}

// Modifier bits in Chrome's input events, and macOS editing commands (Chrome doesn't run Command+A
// and friends from a synthetic key event by itself).
const MOD_BITS = { alt: 1, ctrl: 2, cmd: 4, shift: 8 };
const MAC_COMMANDS = new Map([['a', 'selectAll'], ['c', 'copy'], ['x', 'cut'], ['v', 'paste'], ['z', 'undo']]);
const BUTTON_BITS = { left: 1, right: 2, middle: 4 };

// ---------------------------------------------------------------- the hands

/**
 * @param launch      () => transport (see launchChrome); called again if Chrome was closed
 * @param platform    'win32' uses Ctrl for shortcuts and Windows' own notifications
 * @param notify      (text) => a Mac notification (fixed wording from code)
 * @param mediaType   the screenshots' type (test mode's pretend Chrome uses a made-up SVG picture)
 */
export function createChromeHands({ launch, platform = process.platform, notifier = isWindows(platform) ? windowsNotify : macNotify, mediaType = 'image/jpeg', callMs = CALL_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  let cdp = null;
  let target = null;       // { targetId, sessionId }
  let starting = null;
  let world = null;        // Jarvis's isolated world in the current page (execution context id)
  const binding = `__jarvis_${randomBytes(6).toString('hex')}`;
  const task = { active: false, guard: null, events: [], tookOver: false, tokens: [], cursor: [0, 0], held: false };

  const call = (method, params, ms) => cdp.send(method, params, target?.sessionId, ms);

  async function start() {
    let transport;
    try { transport = launch(); } catch (err) { throw chromeError(err.code === 'CHROME_MISSING' ? 'CHROME_MISSING' : 'CHROME_START'); }
    cdp = createCdp(transport, { callMs });
    cdp.on(onEvent);
    try {
      await cdp.send('Browser.getVersion', {}, undefined, START_MS);
    } catch (err) {
      cdp.kill(); cdp = null;
      throw chromeError(err.code === 'CDP_TIMEOUT' ? 'CHROME_SLOW' : 'CHROME_LOCKED');
    }
    await cdp.send('Target.setDiscoverTargets', { discover: true });
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny', eventsEnabled: true });
  }

  /** Chrome running and Jarvis's tab attached (starting or re-attaching as needed). */
  async function ensure() {
    if (starting) return starting;
    starting = (async () => {
      if (!cdp || cdp.closed) { target = null; await start(); }
      if (!target) await attach();
    })().finally(() => { starting = null; });
    return starting;
  }

  async function attach() {
    const { targetInfos = [] } = await cdp.send('Target.getTargets');
    let page = targetInfos.find((t) => t.type === 'page');
    const targetId = page ? page.targetId : (await cdp.send('Target.createTarget', { url: 'about:blank' })).targetId;
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    target = { targetId, sessionId };
    world = null;
    await call('Page.enable');
    await call('Runtime.enable');
    // The binding exists only in Jarvis's world, so the page can't see or call it.
    await call('Runtime.addBinding', { name: binding, executionContextName: WORLD });
    await call('Page.addScriptToEvaluateOnNewDocument', { source: watchScript(binding), worldName: WORLD });
    await inWorld(watchScript(binding)).catch(() => {});
  }

  /** Jarvis's world in the current page: the one Chrome reported, or made now (same name, same world). */
  async function worldId() {
    if (world) return world;
    const r = await call('Page.createIsolatedWorld', { frameId: target.targetId, worldName: WORLD });
    world = r.executionContextId;
    return world;
  }
  async function inWorld(expression, returnByValue = true) {
    const contextId = await worldId();
    return call('Runtime.evaluate', { expression, contextId, returnByValue }, 5000);
  }

  function push(ev) { if (task.active) task.events.push(ev); }

  function onEvent(msg) {
    const p = msg.params || {};
    if (msg.method === '__closed') { cdp = null; target = null; return; }
    if (msg.method === 'Target.targetDestroyed' && p.targetId === target?.targetId) { target = null; push({ kind: 'closed' }); return; }
    if (msg.method === 'Target.detachedFromTarget' && p.sessionId && p.sessionId === target?.sessionId) { target = null; return; }
    if (msg.method === 'Target.targetCreated' && p.targetInfo?.type === 'page' && p.targetInfo.targetId !== target?.targetId && task.active) {
      void closePopup(p.targetInfo);
      return;
    }
    if (msg.method === 'Browser.downloadWillBegin') { push({ kind: 'download' }); return; }
    // Page loads are checked for the whole browser (Jarvis's tab, its frames and any pop-up).
    if (msg.method === 'Fetch.requestPaused') { void checkLoad(p, msg.sessionId); return; }
    if (msg.sessionId !== target?.sessionId) return;
    if (msg.method === 'Runtime.executionContextCreated') {
      const c = p.context || {};
      if (c.name === WORLD && c.auxData?.frameId === target.targetId) world = c.id;
      return;
    }
    if (msg.method === 'Runtime.executionContextDestroyed' && p.executionContextId === world) { world = null; return; }
    if (msg.method === 'Runtime.executionContextsCleared') { world = null; return; }
    if (msg.method === 'Runtime.bindingCalled' && p.name === binding) { pageInput(String(p.payload)); return; }
    if (msg.method === 'Page.frameNavigated' && p.frame && !p.frame.parentId) { push({ kind: 'navigated', url: `${p.frame.url || ''}${p.frame.urlFragment || ''}` }); return; }
    if (msg.method === 'Page.navigatedWithinDocument' && p.frameId === target?.targetId) { push({ kind: 'navigated', url: String(p.url || '') }); return; }
    if (msg.method === 'Page.javascriptDialogOpening' && task.active) {
      // Never agreed to on the owner's behalf: cancelled, and the task is told what it said.
      void call('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
      push({ kind: 'dialog', type: String(p.type || ''), message: String(p.message || '').slice(0, 300) });
      return;
    }
    if (msg.method === 'Page.fileChooserOpened' && task.active) { push({ kind: 'file-chooser' }); }
  }

  /**
   * A page load during a task, in any frame or tab, checked with the task's guard before anything is
   * sent: a banking site or Jarvis's own page never loads, not even inside a frame (BUG-72) or a pop-up.
   */
  async function checkLoad(p, sessionId) {
    const url = String(p.request?.url || '');
    const answer = (method, params) => cdp?.send(method, { requestId: p.requestId, ...params }, sessionId).catch(() => {});
    if (task.active && task.guard?.(url)) {
      const top = !p.frameId || p.frameId === target?.targetId;
      push({ kind: 'blocked-nav', url, ...(top ? {} : { frame: true }) });
      await answer('Fetch.failRequest', { errorReason: 'Aborted' });
    } else {
      await answer('Fetch.continueRequest');
    }
  }

  async function closePopup(info) {
    let url = String(info.url || '');
    if (!url || url === 'about:blank') {
      // A new tab's address often comes a moment later.
      const until = now() + POPUP_URL_MS;
      const off = cdp.on((m) => { if (m.method === 'Target.targetInfoChanged' && m.params?.targetInfo?.targetId === info.targetId) url = String(m.params.targetInfo.url || url); });
      while (now() < until && (!url || url === 'about:blank')) await sleep(50);
      off();
    }
    await cdp?.send('Target.closeTarget', { targetId: info.targetId }).catch(() => {});
    push({ kind: 'popup', url });
  }

  /** A trusted input event in the page: Jarvis's own if it expected one, otherwise the owner\'s. */
  function pageInput(type) {
    if (!task.active) return;
    const t = now();
    task.tokens = task.tokens.filter((k) => k.until >= t);
    const i = task.tokens.findIndex((k) => k.type === type);
    if (i >= 0) task.tokens.splice(i, 1);
    else task.tookOver = true;
  }
  /**
   * Send one input event that the page will report back. It is expected for as long as Chrome is busy with
   * it and a moment after, so a slow PC doesn't make Jarvis's own event look like the owner's. An event of
   * the owner's in that time still stops the task: it uses up the token, and Jarvis's own then has none.
   */
  async function sendExpected(type, method, params) {
    const token = { type, until: Infinity };
    task.tokens.push(token);
    let grace = TOKEN_MS;
    try { return await call(method, params); } catch (err) {
      if (err.code === 'CDP_TIMEOUT' && type === 'wheel') grace = LATE_WHEEL_MS;
      throw err;
    } finally { token.until = now() + grace; }
  }

  /** A minimised window is never drawn, so scrolling in it would hang: put it back on the screen. */
  async function unminimise() {
    const { windowId, bounds } = await cdp.send('Browser.getWindowForTarget', { targetId: target.targetId });
    if (bounds?.windowState === 'minimized') await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
  }

  // ---- input

  async function mouse(type, [x, y], { button = 'none', clickCount = 0, mods = [], buttons = 0, dx = 0, dy = 0 } = {}) {
    const params = { type, x, y, button, clickCount, buttons, modifiers: modBits(mods), ...(type === 'mouseWheel' ? { deltaX: dx, deltaY: dy } : {}) };
    const reported = { mousePressed: 'mousedown', mouseWheel: 'wheel' }[type];
    if (reported) await sendExpected(reported, 'Input.dispatchMouseEvent', params);
    else await call('Input.dispatchMouseEvent', params);
    task.cursor = [x, y];
  }

  async function key(name, asked, phase) {
    const k = keyInfo(name);
    // Windows: Ctrl does what Command does on a Mac, and Chrome runs Ctrl+A and friends from the key itself.
    const mods = isWindows(platform) ? [...new Set(asked.map((m) => (m === 'cmd' ? 'ctrl' : m)))] : asked;
    const bits = modBits(mods);
    const plain = !mods.some((m) => m === 'cmd' || m === 'ctrl' || m === 'alt');
    let text = plain && k.text ? k.text : undefined;
    if (text && mods.includes('shift') && /^[a-z]$/.test(text)) text = text.toUpperCase();
    const command = mods.length && mods.every((m) => m === 'cmd' || m === 'shift') && mods.includes('cmd')
      ? (name === 'z' && mods.includes('shift') ? 'redo' : MAC_COMMANDS.get(name)) : undefined;
    const params = {
      type: phase === 'down' ? (text ? 'keyDown' : 'rawKeyDown') : 'keyUp',
      key: text && mods.includes('shift') ? text : k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, modifiers: bits,
      ...(phase === 'down' && text ? { text, unmodifiedText: text } : {}),
      ...(phase === 'down' && command ? { commands: [command] } : {}),
    };
    if (phase === 'down') await sendExpected('keydown', 'Input.dispatchKeyEvent', params);
    else await call('Input.dispatchKeyEvent', params);
  }

  async function act(step) {
    const p = step.point || task.cursor;
    switch (step.kind) {
      case 'click': {
        await mouse('mouseMoved', p);
        for (let i = 1; i <= (step.count || 1); i++) {
          const opts = { button: step.button || 'left', clickCount: i, mods: step.mods, buttons: BUTTON_BITS[step.button || 'left'] };
          await mouse('mousePressed', p, opts);
          await mouse('mouseReleased', p, { ...opts, buttons: 0 });
        }
        break;
      }
      case 'move': await mouse('mouseMoved', p, { buttons: task.held ? 1 : 0, button: task.held ? 'left' : 'none' }); break;
      case 'down': await mouse('mousePressed', p, { button: 'left', clickCount: 1, buttons: 1, mods: step.mods }); task.held = true; break;
      case 'up': await mouse('mouseReleased', p, { button: 'left', clickCount: 1, buttons: 0, mods: step.mods }); task.held = false; break;
      case 'drag': {
        await mouse('mouseMoved', step.from);
        await mouse('mousePressed', step.from, { button: 'left', clickCount: 1, buttons: 1, mods: step.mods });
        for (let s = 1; s <= 10; s++) {
          const at = [step.from[0] + (p[0] - step.from[0]) * s / 10, step.from[1] + (p[1] - step.from[1]) * s / 10];
          await mouse('mouseMoved', at, { button: 'left', buttons: 1, mods: step.mods });
        }
        await mouse('mouseReleased', p, { button: 'left', clickCount: 1, buttons: 0, mods: step.mods });
        break;
      }
      case 'scroll':
        if (step.point) await mouse('mouseMoved', p);
        // The task's dx/dy: +1 up or left. Chrome's deltas: positive scrolls down or right.
        await mouse('mouseWheel', p, { mods: step.mods, dx: -step.dx * WHEEL_PX * step.amount, dy: -step.dy * WHEEL_PX * step.amount });
        break;
      case 'key':
        for (let i = 0; i < (step.repeat || 1); i++) { await key(step.key, step.mods, 'down'); await key(step.key, step.mods, 'up'); }
        break;
      case 'hold':
        await key(step.key, step.mods, 'down');
        await sleep(step.seconds * 1000);
        await key(step.key, step.mods, 'up');
        break;
      case 'type': {
        // Typed as text (any language or emoji); a tab moves to the next field. Line breaks never
        // get here (the task refuses them), and are dropped here as well.
        const parts = String(step.text).replace(/[\r\n]/g, '').split('\t');
        for (let i = 0; i < parts.length; i++) {
          if (i > 0) { await key('tab', [], 'down'); await key('tab', [], 'up'); }
          if (parts[i]) await call('Input.insertText', { text: parts[i] });
        }
        break;
      }
      default: throw chromeError('UNKNOWN_STEP');
    }
    return { cursor: [...task.cursor] };
  }

  // ---- reading the page

  async function viewport() {
    const m = await settled(() => call('Page.getLayoutMetrics'));
    const v = m.cssVisualViewport || m.visualViewport || {};
    // The screen's pixel ratio, from Chrome's own numbers (device pixels / CSS pixels), not from the page.
    const dpr = m.cssVisualViewport && m.visualViewport ? m.visualViewport.clientWidth / m.cssVisualViewport.clientWidth : 1;
    return { width: Math.round(v.clientWidth), height: Math.round(v.clientHeight), pageX: v.pageX || 0, pageY: v.pageY || 0, dpr: Number.isFinite(dpr) && dpr > 0 ? dpr : 1 };
  }

  /** Once more after a moment if Chrome is between two pages (a page swap can briefly refuse calls). */
  async function settled(fn) {
    try { return await fn(); } catch (err) {
      if (err.code !== 'CDP_ERROR') throw err;
      await sleep(400);
      return fn();
    }
  }

  async function currentUrl() {
    const h = await settled(() => call('Page.getNavigationHistory'));
    return String(h.entries?.[h.currentIndex]?.url ?? '');
  }

  /** The kind of the focused field, read apart from the page's JavaScript (BUG-74). */
  async function focusedKind() {
    const r = (await inWorld(FOCUS_SCRIPT, false)).result || {};
    if (r.type === 'string') return r.value;
    if (!r.objectId) return 'unknown';
    try {
      const { node } = await call('DOM.describeNode', { objectId: r.objectId, depth: 1, pierce: true });
      return fieldKind(node);
    } finally {
      void call('Runtime.releaseObject', { objectId: r.objectId }).catch(() => {});
    }
  }

  /** Wait for the next page load (or give up quietly after LOAD_MS: the next screenshot shows what there is). */
  function loaded() {
    return new Promise((resolve) => {
      const timer = setTimeout(done, LOAD_MS);
      const off = cdp.on((m) => { if (m.sessionId === target?.sessionId && m.method === 'Page.loadEventFired') done(); if (m.method === '__closed') done(); });
      function done() { clearTimeout(timer); off(); resolve(); }
    });
  }

  return {
    real: true,
    mediaType,

    /** Chrome running and ready: { ok: true }, or { ok: false, reason, line } in plain words. */
    async permissions() {
      try { await ensure(); return { ok: true }; } catch (err) { return startProblem(err); }
    },

    /** The task begins: Jarvis's tab in front, its guards on. `guard(url)` true = never load that page. */
    async begin({ guard } = {}) {
      await ensure();
      Object.assign(task, { active: true, guard, events: [], tookOver: false, tokens: [], held: false });
      await unminimise().catch(() => {});
      await cdp.send('Target.activateTarget', { targetId: target.targetId }).catch(() => {});
      await call('Page.bringToFront').catch(() => {});
      // For the whole browser: Jarvis's tab, frames inside it and pop-ups.
      await cdp.send('Fetch.enable', { patterns: [{ resourceType: 'Document', requestStage: 'Request' }] });
      await call('Page.setInterceptFileChooserDialog', { enabled: true });
      await inWorld(watchScript(binding)).catch(() => {});
    },

    /** The task has ended: pages load normally again, so the owner can use the window themselves. */
    async finish() {
      task.active = false;
      task.guard = null;
      if (!cdp || cdp.closed || !target) return;
      await cdp.send('Fetch.disable').catch(() => {});
      await call('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
    },

    /** Forget earlier input (after an approval card: the owner was busy in Jarvis's own page). */
    watch() { task.tookOver = false; task.tokens = []; },

    /** The page size in CSS pixels (the space clicks use). */
    async display() {
      if (!target) throw chromeError('CHROME_GONE');
      const v = await viewport();
      return { width: v.width, height: v.height };
    },

    /** { url, secureField, tookOver, events }: the exact top-frame address, the focused field, and what happened since the last look. */
    async probe({ secure = false } = {}) {
      if (!cdp || cdp.closed || !target) throw chromeError('CHROME_GONE');
      const url = await currentUrl();
      let secureField = false;
      if (secure) {
        const kind = await focusedKind().catch(() => 'unknown');
        secureField = kind === 'secure' ? true : kind === 'unknown' ? null : false;
      }
      const events = task.events.splice(0);
      return { url, secureField, tookOver: task.tookOver, events, cursor: [...task.cursor] };
    },

    act,

    /** Open a web address in Jarvis's tab. { ok, blocked? } */
    async navigate(url) {
      if (!target) throw chromeError('CHROME_GONE');
      const wait = loaded();
      const r = await call('Page.navigate', { url });
      if (r.errorText) return { ok: false, blocked: /ERR_ABORTED|BLOCKED_BY_CLIENT/.test(r.errorText) };
      if (r.loaderId) await wait;
      return { ok: true };
    },

    /** The address one step back in this tab's history, or '' if there is none. */
    async previousUrl() {
      const h = await call('Page.getNavigationHistory');
      return h.currentIndex > 0 ? String(h.entries[h.currentIndex - 1].url || '') : '';
    },

    /** One step back in this tab's history. */
    async back() {
      const h = await call('Page.getNavigationHistory');
      if (!(h.currentIndex > 0)) return { ok: false };
      const wait = loaded();
      await call('Page.navigateToHistoryEntry', { entryId: h.entries[h.currentIndex - 1].id });
      await wait;
      return { ok: true };
    },

    /** A JPEG of the page as it is on screen, `width` × `height`, as base64. Never written to disk. */
    async screenshot({ width, height }) {
      if (!target) throw chromeError('CHROME_GONE');
      const v = await viewport();
      // The page is drawn at the screen's pixel ratio; the clip's scale brings it to the size asked for.
      const scale = Math.min(width / v.width, height / v.height) / v.dpr;
      const r = await call('Page.captureScreenshot', {
        format: 'jpeg', quality: 80, captureBeyondViewport: false,
        clip: { x: v.pageX, y: v.pageY, width: v.width, height: v.height, scale },
      });
      return r.data;
    },

    /** A macOS notification (fixed wording from code). */
    notify: (text) => Promise.resolve(notifier(String(text))).catch(() => {}),

    /** Settings' "Open Jarvis's browser": start it if needed and bring it to the front. */
    async open() {
      try {
        await ensure();
        await cdp.send('Target.activateTarget', { targetId: target.targetId }).catch(() => {});
        await call('Page.bringToFront').catch(() => {});
        return { ok: true };
      } catch (err) { return startProblem(err); }
    },

    /** Jarvis is stopping: close its Chrome. */
    async close() {
      if (!cdp || cdp.closed) return;
      const c = cdp;
      await c.send('Browser.close', {}, undefined, 2000).catch(() => {});
      c.kill();
    },
  };
}

function modBits(mods = []) { return (mods || []).reduce((b, m) => b | (MOD_BITS[m] || 0), 0); }

/** A start problem in plain words. */
export function startProblem(err) {
  if (err.code === 'CHROME_MISSING') return { ok: false, reason: 'chrome-missing', line: forThisPlatform(CHROME_LINES.missing) };
  if (err.code === 'CHROME_SLOW') return { ok: false, reason: 'chrome-slow', line: CHROME_LINES.slow };
  return { ok: false, reason: 'chrome-locked', line: CHROME_LINES.locked };
}

// A Mac notification: text passed as an argument, never as script text.
const NOTIFY = ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Jarvis"', '-e', 'end run'];
function macNotify(text) {
  return new Promise((resolve) => { execFile('osascript', [...NOTIFY, text], { timeout: 5000 }, () => resolve()); });
}
