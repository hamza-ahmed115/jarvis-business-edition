// Screen control's "hands": screenshots, mouse, keyboard and what's on screen, built only from
// macOS's own tools (no installs):
//   - screenshots: `screencapture` (main display) and `sips` (resize), through a private temp folder
//   - mouse and keyboard: `osascript -l JavaScript` (JXA) posting Core Graphics events
//   - what's in front: the same JXA script reads the front app, the app under a point, the browser's
//     page address, the focused field's kind, the cursor and how long since the last real input.
// Every program is started with execFile and an argument list, never through a shell. The JXA script
// is one fixed text in this file; Claude's values reach it only as one JSON argument, so nothing
// Claude writes can become script code. Main display only.
//
// `run(cmd, args, { timeout })` resolves stdout; tests pass a stand-in that records and never runs.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { BROWSERS } from './policy.js';

// Screenshot sizing (computer use docs, "Size screenshots to fit image limits"): at most 4,784 visual
// tokens (⌈w/28⌉ × ⌈h/28⌉) and 2,576 px on the long edge for these models. Jarvis keeps to 1,920 px,
// which the docs advise for speed, and which covers the owner's screens at one image pixel per point.
export const MAX_LONG_EDGE = 1920;
export const MAX_VISUAL_TOKENS = 4784;
const TOKENS = (w, h) => Math.ceil(w / 28) * Math.ceil(h / 28);

/** The screenshot size for a display of w × h points: { width, height, scale } (image px per point). */
export function imageSize(w, h) {
  let s = Math.min(1, MAX_LONG_EDGE / Math.max(w, h));
  while (TOKENS(Math.floor(w * s), Math.floor(h * s)) > MAX_VISUAL_TOKENS) s *= 0.98;
  return { width: Math.floor(w * s), height: Math.floor(h * s), scale: s };
}

// ---------------------------------------------------------------- keys

// macOS virtual key codes (US layout positions) for the key names Claude uses (xdotool-style).
const CODES = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  1: 18, 2: 19, 3: 20, 4: 21, 6: 22, 5: 23, '=': 24, equal: 24, 9: 25, 7: 26, '-': 27, minus: 27, 8: 28, 0: 29,
  ']': 30, bracketright: 30, o: 31, u: 32, '[': 33, bracketleft: 33, i: 34, p: 35, return: 36, enter: 36, l: 37, j: 38,
  "'": 39, apostrophe: 39, k: 40, ';': 41, semicolon: 41, '\\': 42, backslash: 42, ',': 43, comma: 43, '/': 44, slash: 44,
  n: 45, m: 46, '.': 47, period: 47, tab: 48, space: 49, ' ': 49, '`': 50, grave: 50, backspace: 51, escape: 53, esc: 53,
  delete: 117, forwarddelete: 117, home: 115, end: 119, page_up: 116, pageup: 116, prior: 116, page_down: 121, pagedown: 121, next: 121,
  left: 123, right: 124, down: 125, up: 126, kp_enter: 76,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
};
const MODS = { shift: 'shift', ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', opt: 'alt', super: 'cmd', cmd: 'cmd', command: 'cmd', meta: 'cmd', win: 'cmd' };

/** Modifier names ("ctrl+shift") as Jarvis's own names, or null if one isn't a modifier. */
export function parseMods(text) {
  if (!text) return [];
  const out = [];
  for (const p of String(text).toLowerCase().split('+').map((x) => x.trim()).filter(Boolean)) {
    if (!MODS[p]) return null;
    out.push(MODS[p]);
  }
  return out;
}

/** "ctrl+s", "Return", "super+shift+t" -> { code, mods }, or null for a key Jarvis doesn't know. */
export function parseKey(text) {
  const parts = String(text || '').split('+').map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return null;
  const last = parts.pop();
  const mods = parseMods(parts.join('+'));
  if (!mods) return null;
  const k = last.length === 1 ? last.toLowerCase() : last.toLowerCase().replace(/^kp_?(?=\d)/, '');
  if (k in CODES) return { code: CODES[k], mods };
  // A modifier pressed on its own ("shift").
  const own = { shift: 56, ctrl: 59, alt: 58, cmd: 55 }[MODS[k]];
  return own != null ? { code: own, mods: [] } : null;
}

// ---------------------------------------------------------------- the JXA script (fixed text)

const JXA = String.raw`
ObjC.import('CoreGraphics');
ObjC.import('AppKit');
ObjC.import('ApplicationServices');
function sleep(s) { $.NSThread.sleepForTimeInterval(s); }
function post(ev) { $.CGEventPost($.kCGHIDEventTap, ev); }
function appInfo(a) { return a && !a.isNil() ? { id: ObjC.unwrap(a.bundleIdentifier) || '', name: ObjC.unwrap(a.localizedName) || '' } : null; }
function cursor() { var p = $.CGEventGetLocation($.CGEventCreate(null)); return [p.x, p.y]; }
var FLAGS = { shift: 0x20000, ctrl: 0x40000, alt: 0x80000, cmd: 0x100000 };
function flagsOf(mods) { var f = 0; (mods || []).forEach(function (m) { f |= FLAGS[m] || 0; }); return f; }

// The app owning the frontmost ordinary window at a point (what a click there would reach).
function appAt(x, y) {
  var list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0))) || [];
  for (var i = 0; i < list.length; i++) {
    var w = list[i], b = w.kCGWindowBounds;
    if (w.kCGWindowLayer !== 0 || !b || w.kCGWindowAlpha === 0) continue;
    if (x >= b.X && x < b.X + b.Width && y >= b.Y && y < b.Y + b.Height) {
      return appInfo($.NSRunningApplication.runningApplicationWithProcessIdentifier(w.kCGWindowOwnerPID));
    }
  }
  return null;
}

// The page address in a browser's front window, and in its window at a point (front one if none matches).
function pages(id, kind, point) {
  var app = Application(id);
  var wins = app.windows();
  var front = null, at = null;
  for (var i = 0; i < wins.length; i++) {
    var w = wins[i], url;
    try { if (kind === 'safari' ? w.miniaturized() : w.minimized()) continue; } catch (e) {}
    try { url = String((kind === 'safari' ? w.currentTab() : w.activeTab()).url() || ''); } catch (e) { continue; }
    if (front === null) front = url;
    if (point && at === null) {
      try { var b = w.bounds(); if (point[0] >= b.x && point[0] < b.x + b.width && point[1] >= b.y && point[1] < b.y + b.height) at = url; } catch (e) {}
    }
  }
  if (front === null) front = '';
  return { front: front, at: at === null ? front : at };
}

// Is the focused field a password field? null when it can't be told.
function secureField() {
  var sys = $.AXUIElementCreateSystemWide();
  var f = Ref();
  if ($.AXUIElementCopyAttributeValue(sys, $('AXFocusedUIElement'), f) !== 0) return null;
  var r = Ref();
  if ($.AXUIElementCopyAttributeValue(f[0], $('AXSubrole'), r) !== 0) return false;
  var v = r[0];
  try { v = ObjC.unwrap(ObjC.castRefToObject(v)); } catch (e) { try { v = ObjC.unwrap(v); } catch (e2) {} }
  return String(v) === 'AXSecureTextField';
}

function probe(a) {
  var out = { cursor: cursor(), idle: $.CGEventSourceSecondsSinceLastEventType($.kCGEventSourceStateHIDSystemState, 0xFFFFFFFF) };
  out.front = appInfo($.NSWorkspace.sharedWorkspace.frontmostApplication);
  out.target = a.point ? appAt(a.point[0], a.point[1]) : null;
  var ids = [out.front && out.front.id, out.target && out.target.id];
  out.frontUrl = null; out.pointUrl = null;
  try {
    if (out.front && a.browsers[out.front.id]) out.frontUrl = pages(out.front.id, a.browsers[out.front.id], null).front;
    if (out.target && a.browsers[out.target.id]) out.pointUrl = pages(out.target.id, a.browsers[out.target.id], a.point).at;
  } catch (e) { out.urlError = e.errorNumber === -1743 ? 'automation' : 'unknown'; }
  if (a.secure) out.secureField = secureField();
  return out;
}

function mouse(type, x, y, button, flags, clicks) {
  var ev = $.CGEventCreateMouseEvent(null, type, { x: x, y: y }, button);
  if (clicks) $.CGEventSetIntegerValueField(ev, $.kCGMouseEventClickState, clicks);
  if (flags) $.CGEventSetFlags(ev, flags);
  post(ev);
}
var BUTTONS = { left: [1, 2, 0], right: [3, 4, 1], middle: [25, 26, 2] };
function moveTo(x, y, held) { mouse(held ? 6 : 5, x, y, 0, 0, 0); sleep(0.05); }
function key(code, flags, down) { var ev = $.CGEventCreateKeyboardEvent(null, code, down); if (flags) $.CGEventSetFlags(ev, flags); post(ev); }
function typeChar(ch) {
  if (ch === '\n' || ch === '\r') return;   // never Return from typed text (agent.js refuses it; this is a backstop)
  if (ch === '\t') { key(48, 0, true); key(48, 0, false); return; }
  [true, false].forEach(function (down) {
    var ev = $.CGEventCreateKeyboardEvent(null, 0, down);
    var r = Ref('S'); r[0] = ch.charCodeAt(0);
    $.CGEventKeyboardSetUnicodeString(ev, 1, r);
    post(ev);
  });
}

function act(a) {
  var f = flagsOf(a.mods), p = a.point;
  switch (a.kind) {
    case 'click': {
      var b = BUTTONS[a.button || 'left'];
      if (p) moveTo(p[0], p[1], false); else p = cursor();
      for (var i = 1; i <= (a.count || 1); i++) { mouse(b[0], p[0], p[1], b[2], f, i); mouse(b[1], p[0], p[1], b[2], f, i); sleep(0.06); }
      break;
    }
    case 'move': moveTo(p[0], p[1], a.held); break;
    case 'down': p = cursor(); mouse(1, p[0], p[1], 0, f, 1); break;
    case 'up': p = cursor(); mouse(2, p[0], p[1], 0, f, 1); break;
    case 'drag': {
      moveTo(a.from[0], a.from[1], false);
      mouse(1, a.from[0], a.from[1], 0, f, 1); sleep(0.08);
      for (var s = 1; s <= 12; s++) { mouse(6, a.from[0] + (p[0] - a.from[0]) * s / 12, a.from[1] + (p[1] - a.from[1]) * s / 12, 0, f, 0); sleep(0.02); }
      mouse(2, p[0], p[1], 0, f, 1);
      break;
    }
    case 'scroll': {
      if (p) moveTo(p[0], p[1], false);
      for (var n = 0; n < a.amount; n++) {
        var ev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitLine, 1, 0);
        $.CGEventSetIntegerValueField(ev, 11, a.dy * 3);   // up/down, in lines
        $.CGEventSetIntegerValueField(ev, 12, a.dx * 3);   // left/right
        if (f) $.CGEventSetFlags(ev, f);
        post(ev); sleep(0.03);
      }
      break;
    }
    case 'key':
      for (var k = 0; k < (a.repeat || 1); k++) { key(a.code, f, true); key(a.code, f, false); sleep(0.03); }
      break;
    case 'hold': key(a.code, f, true); sleep(a.seconds); key(a.code, f, false); break;
    case 'type':
      for (var c = 0; c < a.text.length; c++) { typeChar(a.text[c]); sleep(0.008); }
      break;
  }
  return { cursor: cursor() };
}

function run(argv) {
  var a = JSON.parse(argv[0]);
  var out;
  if (a.op === 'display') { var d = $.CGDisplayBounds($.CGMainDisplayID()); out = { width: d.size.width, height: d.size.height }; }
  else if (a.op === 'perms') {
    ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []]);
    out = { screen: !!$.CGPreflightScreenCaptureAccess(), accessibility: !!$.AXIsProcessTrusted() };
  }
  else if (a.op === 'probe') out = probe(a);
  else if (a.op === 'act') out = act(a.step);
  return JSON.stringify(out);
}
`;

/**
 * A short, fixed reason for a failed program run, safe for the logs. Never err.message: Node puts the
 * whole command line in it (the script and Claude's JSON, so typed text) when a program times out.
 */
export function failReason(err) {
  if (!err) return 'error';
  if (err.killed) return 'timeout';
  if (typeof err.code === 'number') return `exit ${err.code}`;
  if (typeof err.code === 'string' && /^[A-Z][A-Z0-9_]{1,30}$/.test(err.code)) return err.code;
  if (typeof err.signal === 'string' && /^SIG[A-Z0-9]{1,10}$/.test(err.signal)) return err.signal;
  return 'error';
}

const NOTIFY = ['-e', 'on run argv', '-e', 'display notification (item 1 of argv) with title "Jarvis"', '-e', 'end run'];

function execRun(cmd, args, { timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

/**
 * The real hands. Every call is short-lived (one program run); nothing stays running.
 * Screenshots go through a fresh private temp folder (mkdtemp makes it readable only by the owner's
 * account) that is deleted in `finally` right after the image is read: macOS has no built-in way to
 * hand `screencapture` output straight to a program without a file or the clipboard (which is the owner's).
 */
export function createHands({ run = execRun, tmpRoot = os.tmpdir() } = {}) {
  const jxa = async (arg, timeout) => JSON.parse(await run('osascript', ['-l', 'JavaScript', '-e', JXA, JSON.stringify(arg)], { timeout }));
  return {
    real: true,
    /** The main display's size in points (the space mouse events use). */
    display: () => jxa({ op: 'display' }),
    /** { screen, accessibility }: has the app running Jarvis been allowed to see and control the screen? */
    permissions: () => jxa({ op: 'perms' }),
    /** What's on screen right now (see the JXA probe). `point`: a target in points; `secure`: check the focused field. */
    probe: ({ point = null, secure = false } = {}) => jxa({ op: 'probe', point, secure, browsers: BROWSERS }),
    /** Post one action's events. Returns { cursor } where the pointer ended up. */
    act: (step) => jxa({ op: 'act', step }, 60000),
    /** A JPEG of the main display at `width` × `height`, as base64. */
    async screenshot({ width, height }) {
      const dir = fs.mkdtempSync(path.join(tmpRoot, 'jarvis-screen-'));
      const raw = path.join(dir, 'raw.jpg');
      const out = path.join(dir, 'shot.jpg');
      try {
        await run('screencapture', ['-x', '-m', '-t', 'jpg', raw]);
        await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', '-z', String(height), String(width), raw, '--out', out]);
        return fs.readFileSync(out).toString('base64');
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    /** A macOS notification (fixed wording from code). */
    notify: (text) => run('osascript', [...NOTIFY, String(text)]).catch(() => {}),
  };
}
