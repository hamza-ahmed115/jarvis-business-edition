// Screen tasks' code-level guards (docs/browser-control-plan.md, "Never does"). These are backstops
// that hold whatever Claude decides. Jarvis works only in its own Chrome window, so they are about
// the page: before every action, before every screenshot and on every page load the screen task asks
// them about the exact address of the page (read from Chrome itself), and before typing about the
// focused field and the text. Pure functions, so they are tested directly.

// Banking, payment and crypto sites. A short readable list of exact sites,
// plus words that mark a site as one: "bank" anywhere in a part of the address, or a part that is
// (or starts with) one of the names below.
export const BLOCKED_HOSTS = ['paypal.com', 'stripe.com', 'wise.com', 'revolut.com', 'monzo.com', 'starlingbank.com',
  'barclays.co.uk', 'hsbc.co.uk', 'natwest.com', 'lloydsbank.com', 'santander.co.uk', 'halifax.co.uk', 'nationwide.co.uk',
  'coinbase.com', 'binance.com', 'kraken.com', 'crypto.com', 'americanexpress.com', 'klarna.com'];
const MONEY_WORDS = ['paypal', 'stripe', 'wise', 'revolut', 'monzo', 'starling', 'barclays', 'hsbc', 'natwest', 'lloyds', 'santander',
  'halifax', 'nationwide', 'coinbase', 'binance', 'kraken', 'amex', 'americanexpress', 'klarna', 'venmo', 'chase', 'wellsfargo', 'capitalone'];

// Password-manager websites: the site and all its sub-sites.
export const PASSWORD_HOSTS = ['1password.com', '1password.eu', '1password.ca', 'bitwarden.com', 'bitwarden.eu', 'lastpass.com',
  'dashlane.com', 'keepersecurity.com', 'keepersecurity.eu', 'nordpass.com', 'roboform.com', 'enpass.io', 'pass.proton.me', 'passwords.google.com'];

/** True for a password manager's website (or Proton Pass's pages at proton.me/pass). */
export function passwordSite(url) {
  let u;
  try { u = new URL(String(url || '')); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  const h = u.hostname.toLowerCase().replace(/\.+$/, '');
  if (PASSWORD_HOSTS.some((p) => h === p || h.endsWith(`.${p}`))) return true;
  return (h === 'proton.me' || h.endsWith('.proton.me')) && /^\/pass(\/|$)/i.test(u.pathname);
}

/** True for a banking, payment or crypto site. */
export function blockedHost(host) {
  const h = String(host || '').toLowerCase().replace(/\.$/, '');
  if (!h) return false;
  if (BLOCKED_HOSTS.some((b) => h === b || h.endsWith(`.${b}`))) return true;
  const labels = h.split('.');
  return labels.some((l) => l.includes('bank') || MONEY_WORDS.some((w) => l === w || l.startsWith(w)));
}

/** The host of a web address, or '' (about:blank, a new tab page, nothing). */
export function hostOf(url) {
  try { const u = new URL(String(url || '')); return /^https?:$/.test(u.protocol) ? u.hostname : ''; } catch { return ''; }
}

/** Jarvis's own window: its page on this Mac, at its own port. */
export function isJarvisPage(url, port) {
  try {
    const u = new URL(String(url || ''));
    return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && String(u.port || (u.protocol === 'https:' ? 443 : 80)) === String(port);
  } catch { return false; }
}

/** True if the text holds a 13 to 19 digit number (spaces or dashes allowed) that passes the card-number check. */
export function hasCardNumber(text) {
  // Whole numbers only (digits with single spaces or dashes between them), so a long order number
  // isn't searched for a lucky 13-digit stretch inside it.
  for (const m of String(text || '').matchAll(/\d(?:[ -]?\d)*/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return true;
  }
  return false;
}
function luhn(digits) {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0 && !/^0+$/.test(digits);
}

/** The site's verdict on a page address: { stop, reason, line } for a site Jarvis never works in, else null. */
export function judgeSite(url) {
  if (passwordSite(url)) return { stop: true, reason: 'password-site', line: 'I stopped: that is a password manager’s website, and I never work in those. Please carry on there yourself.' };
  if (blockedHost(hostOf(url))) return { stop: true, reason: 'blocked-site', line: 'I stopped: that is a banking or payment website, and I never work in those. Please carry on there yourself.' };
  return null;
}

export const JARVIS_PAGE_REFUSAL = 'Refused: that is Jarvis\'s own page. Never open it or act on it. Use go_to_page to open the website you need.';

/**
 * The verdict on one action, from what the page reports just before it (hands.probe):
 *   null              go ahead
 *   { stop, reason }  the task ends now, with a plain reason for the owner
 *   { refuse }        this action is refused; Claude is told why and may carry on
 * `info.url`: the page's exact address. `typing`: the text about to be typed, if any.
 */
export function judgeAction(info, { typing = null, port } = {}) {
  if (typeof info.url !== 'string') return { stop: true, reason: 'page-unknown', line: 'I stopped: I couldn’t check which website the Jarvis window is showing, so I didn’t carry on.' };
  const site = judgeSite(info.url);
  if (site) return site;
  if (isJarvisPage(info.url, port)) return { refuse: JARVIS_PAGE_REFUSAL };
  if (typing != null) {
    if (info.secureField) return { refuse: 'Refused: that is a password field. Never type passwords. Stop here and tell the owner they need to type it themselves.' };
    // A field inside another website's frame (card forms often are) can't be checked, so it isn't treated as safe.
    if (info.secureField === null) return { refuse: 'Refused: that field is inside another website\'s frame, so Jarvis can\'t check it isn\'t a password or card field. Stop here and tell the owner they need to type it themselves.' };
    if (hasCardNumber(typing)) return { refuse: 'Refused: that text contains a card or account number. Never type those. Stop here and tell the owner they need to enter it themselves.' };
  }
  return null;
}
