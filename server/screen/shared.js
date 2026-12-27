// Small pieces the screen task and its hands share: screenshot sizing, key names, and safe failure
// reasons for the logs. No side effects; tested directly.

// Screenshot sizing (computer use docs, "Size screenshots to fit image limits"): at most 4,784 visual
// tokens (⌈w/28⌉ × ⌈h/28⌉) and 2,576 px on the long edge for these models. Jarvis keeps to 1,920 px,
// which the docs advise for speed.
export const MAX_LONG_EDGE = 1920;
export const MAX_VISUAL_TOKENS = 4784;
const TOKENS = (w, h) => Math.ceil(w / 28) * Math.ceil(h / 28);

/** The screenshot size for a page of w × h (CSS pixels): { width, height, scale } (image px per CSS px). */
export function imageSize(w, h) {
  let s = Math.min(1, MAX_LONG_EDGE / Math.max(w, h));
  while (TOKENS(Math.floor(w * s), Math.floor(h * s)) > MAX_VISUAL_TOKENS) s *= 0.98;
  return { width: Math.floor(w * s), height: Math.floor(h * s), scale: s };
}

// ---------------------------------------------------------------- keys

// The key names Claude uses (xdotool-style), as Chrome's key events: { key, code, keyCode, text? }.
// Maps, not plain objects, so names like "constructor" or "__proto__" are never taken as keys.
const KEYS = new Map();
const add = (names, key, code, keyCode, text) => { for (const n of names) KEYS.set(n, { key, code, keyCode, ...(text ? { text } : {}) }); };
for (const ch of 'abcdefghijklmnopqrstuvwxyz') add([ch], ch, `Key${ch.toUpperCase()}`, ch.toUpperCase().charCodeAt(0), ch);
for (const d of '0123456789') add([d], d, `Digit${d}`, d.charCodeAt(0), d);
add(['return', 'enter', 'kp_enter'], 'Enter', 'Enter', 13, '\r');
add(['tab'], 'Tab', 'Tab', 9);
add(['space', ' '], ' ', 'Space', 32, ' ');
add(['backspace'], 'Backspace', 'Backspace', 8);
add(['escape', 'esc'], 'Escape', 'Escape', 27);
add(['delete', 'forwarddelete'], 'Delete', 'Delete', 46);
add(['home'], 'Home', 'Home', 36);
add(['end'], 'End', 'End', 35);
add(['page_up', 'pageup', 'prior'], 'PageUp', 'PageUp', 33);
add(['page_down', 'pagedown', 'next'], 'PageDown', 'PageDown', 34);
add(['left'], 'ArrowLeft', 'ArrowLeft', 37);
add(['up'], 'ArrowUp', 'ArrowUp', 38);
add(['right'], 'ArrowRight', 'ArrowRight', 39);
add(['down'], 'ArrowDown', 'ArrowDown', 40);
for (let i = 1; i <= 12; i++) add([`f${i}`], `F${i}`, `F${i}`, 111 + i);
add(['-', 'minus'], '-', 'Minus', 189, '-');
add(['=', 'equal'], '=', 'Equal', 187, '=');
add(['[', 'bracketleft'], '[', 'BracketLeft', 219, '[');
add([']', 'bracketright'], ']', 'BracketRight', 221, ']');
add(['\\', 'backslash'], '\\', 'Backslash', 220, '\\');
add([';', 'semicolon'], ';', 'Semicolon', 186, ';');
add(["'", 'apostrophe'], "'", 'Quote', 222, "'");
add([',', 'comma'], ',', 'Comma', 188, ',');
add(['.', 'period'], '.', 'Period', 190, '.');
add(['/', 'slash'], '/', 'Slash', 191, '/');
add(['`', 'grave'], '`', 'Backquote', 192, '`');
// A modifier pressed on its own ("shift").
add(['shift'], 'Shift', 'ShiftLeft', 16);
add(['ctrl', 'control'], 'Control', 'ControlLeft', 17);
add(['alt', 'option', 'opt'], 'Alt', 'AltLeft', 18);
add(['super', 'cmd', 'command', 'meta', 'win'], 'Meta', 'MetaLeft', 91);

const MODS = new Map([['shift', 'shift'], ['ctrl', 'ctrl'], ['control', 'ctrl'], ['alt', 'alt'], ['option', 'alt'], ['opt', 'alt'],
  ['super', 'cmd'], ['cmd', 'cmd'], ['command', 'cmd'], ['meta', 'cmd'], ['win', 'cmd']]);

/** Modifier names ("ctrl+shift") as Jarvis's own names, or null if one isn't a modifier. */
export function parseMods(text) {
  if (!text) return [];
  const out = [];
  for (const p of String(text).toLowerCase().split('+').map((x) => x.trim()).filter(Boolean)) {
    if (!MODS.has(p)) return null;
    out.push(MODS.get(p));
  }
  return out;
}

/** "ctrl+s", "Return", "super+shift+t" -> { key: 'Enter' | 'a' | ..., mods }, or null for a key Jarvis doesn't know. */
export function parseKey(text) {
  const parts = String(text || '').split('+').map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return null;
  const last = parts.pop().toLowerCase();
  const mods = parseMods(parts.join('+'));
  if (!mods || !KEYS.has(last)) return null;
  return { key: last, mods };
}

/** Chrome's description of a key name parseKey accepted, or null. */
export function keyInfo(name) {
  return KEYS.get(String(name)) || null;
}

// ---------------------------------------------------------------- logs

/**
 * A short, fixed reason for a failure, safe for the logs. Never err.message: Node puts a whole
 * command line in it when a program times out, and a page's error text can hold anything.
 */
export function failReason(err) {
  if (!err) return 'error';
  if (err.killed) return 'timeout';
  if (typeof err.code === 'number') return `exit ${err.code}`;
  if (typeof err.code === 'string' && /^[A-Z][A-Z0-9_]{1,30}$/.test(err.code)) return err.code;
  if (typeof err.signal === 'string' && /^SIG[A-Z0-9]{1,10}$/.test(err.signal)) return err.signal;
  return 'error';
}
