// Jarvis's words on a Windows PC: the same sentences, with Windows' names for things. Used by the window
// and by the server (server/windows.js). Nothing changes on a Mac.

const SWAPS = [
  // Signing in to Google. Command Prompt, not PowerShell: PowerShell blocks tools installed with npm at first.
  [/Press Cmd \+ Space, type Terminal, and press Return\./g, 'Press the Windows key, type cmd, and press Enter. A black window called Command Prompt opens.'],
  [/Open the <b>Terminal<\/b> app \(press <kbd class="k">Cmd<\/kbd> \+ <kbd class="k">Space<\/kbd>, type <b>Terminal<\/b>, press Return\)\./g,
    'Open <b>Command Prompt</b> (press the <kbd class="k">Windows</kbd> key, type <b>cmd</b>, press Enter).'],
  [/\bTerminal\b/g, 'Command Prompt'],
  [/\bpress Return\b/g, 'press Enter'],
  // The microphone.
  [/Apple menu → System Settings → Privacy (&amp;|&) Security → Microphone → turn on Google Chrome/g, 'Start → Settings → Privacy $1 security → Microphone → turn on “Let desktop apps access your microphone”'],
  [/Open the Apple menu → System Settings → Privacy (&amp;|&) Security → Microphone, turn on Google Chrome/g, 'Open Start → Settings → Privacy $1 security → Microphone, turn on “Let desktop apps access your microphone”'],
  [/Apple menu → System Settings → Sound → Input/g, 'Start → Settings → System → Sound → Input'],
  [/Apple menu → System Settings → Notifications → Google Chrome/g, 'Start → Settings → System → Notifications → Google Chrome'],
  [/\bin your Applications folder\b/g, 'on this PC'],
  [/\bMac voice\b/g, 'PC voice'],
  [/\bCmd\b/g, 'Ctrl'],
  [/\bin Finder\b/g, 'in File Explorer'],
  [/\bMac apps\b/g, 'Windows apps'],
  [/\b(the owner['’]s|[Yy]our|[Tt]heir|[Tt]his|[Tt]he) Mac\b/g, '$1 PC'],
];

/** A sentence (or a piece of the page) in Windows' words. */
export function windowsWording(text) {
  return SWAPS.reduce((t, [from, to]) => t.replace(from, to), String(text ?? ''));
}

/** Is this window open on a Windows PC? */
export function onWindows(nav = globalThis.navigator) {
  return /^Windows$/i.test(nav?.userAgentData?.platform || '') || /\bWindows NT\b/.test(nav?.userAgent || '');
}

/** The page's own fixed text (index.html), once, before anything the owner said is on it. Nothing happens on a Mac. */
export function wordPage(root, windows = onWindows()) {
  if (!windows) return;
  const walk = root.ownerDocument.createTreeWalker(root, 4);       // 4: text only
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.data.includes('Mac') && !/^(SCRIPT|STYLE)$/.test(n.parentNode.nodeName)) n.data = windowsWording(n.data);
}

/** Text, a list, or a notice's { text, title, steps } in this computer's words. On a Mac: exactly as given. */
export function forThisComputer(value, windows = onWindows()) {
  if (!windows || value == null) return value;
  if (typeof value === 'string') return windowsWording(value);
  if (Array.isArray(value)) return value.map((v) => forThisComputer(v, true));
  return { ...value, ...Object.fromEntries(['text', 'title', 'steps'].filter((k) => value[k]).map((k) => [k, forThisComputer(value[k], true)])) };
}
