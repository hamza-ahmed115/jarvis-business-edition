// Which web addresses an agent may read with WebFetch. WebFetch runs on the Mac itself, outside any
// sandbox, so without this an agent (or a web page giving it orders) could read Jarvis's own server on
// localhost:8765, the router's admin page or anything else on the home network. Refused:
//   - anything but plain http and https (file:, data:, ftp:, javascript: ...), and addresses with a name
//     and password in them;
//   - this Mac (localhost, 127.0.0.0/8, ::1, 0.0.0.0, ::), private and link-local ranges (10/8, 172.16/12,
//     192.168/16, 169.254/16, 100.64/10, fc00::/7, fe80::/10), multicast and reserved ranges, and the same
//     addresses written inside IPv6 (::ffff:127.0.0.1, 64:ff9b::/96, 2002::/16);
//   - local names (.local, .localhost, .internal, .home.arpa, .lan, and names with no dot);
//   - any name that resolves to one of those addresses (checked just before the fetch).
// The URL parser turns odd ways of writing an address (2130706433, 0x7f.1, 127.1) into the plain form
// first, so they're caught too. Left over: a site whose name points somewhere public when checked and
// somewhere private a moment later (DNS rebinding); WebFetch itself only follows redirects on the same host.

import dns from 'node:dns';
import net from 'node:net';

const LOCAL_NAMES = /(^|\.)(localhost|local|internal|home\.arpa|lan|intranet|corp|localdomain)$/i;

/** [a, b, c, d] for a dotted IPv4 address, or null. */
function v4Parts(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.every((n) => n <= 255) ? p : null;
}

/** True for an IPv4 address that isn't on the public internet. */
export function privateV4(ip) {
  const p = v4Parts(ip);
  if (!p) return true;                       // not understood: refused
  const [a, b, c] = p;
  return a === 0 || a === 10 || a === 127 || a >= 224                    // "this network", private, this Mac, multicast, reserved
    || (a === 100 && b >= 64 && b <= 127)                                  // carrier-grade NAT
    || (a === 169 && b === 254)                                            // link-local (and cloud metadata)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 192 && b === 0 && (c === 0 || c === 2))                      // IETF and documentation
    || (a === 198 && (b === 18 || b === 19))                               // benchmarking
    || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113);
}

/** The 8 groups of an IPv6 address as numbers (an embedded dotted IPv4 tail included), or null. */
function v6Groups(ip) {
  let s = String(ip).toLowerCase().replace(/%.*$/, '');
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (tail) {
    const p = v4Parts(tail[1]);
    if (!p) return null;
    s = s.slice(0, -tail[1].length) + `${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const part = (h) => (h ? h.split(':') : []);
  const head = part(halves[0]);
  const rest = halves.length === 2 ? part(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0) return null;
  const all = [...head, ...Array(fill).fill('0'), ...rest];
  if (all.length !== 8 || all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}
const v4From = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** True for an IPv6 address that isn't on the public internet (or hides one that isn't). */
export function privateV6(ip) {
  const g = v6Groups(ip);
  if (!g) return true;
  if (g.slice(0, 7).every((x) => x === 0) && g[7] <= 1) return true;                     // :: and ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true;                                           // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;             // link-local, old site-local
  if ((g[0] & 0xff00) === 0xff00) return true;                                           // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;                                   // documentation
  // IPv4 inside IPv6: mapped (::ffff:a.b.c.d), compatible (::a.b.c.d), NAT64 (64:ff9b::/96) and 6to4 (2002:AABB:CCDD::).
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return privateV4(v4From(g[6], g[7]));
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return privateV4(v4From(g[6], g[7]));
  if (g[0] === 0x2002) return privateV4(v4From(g[1], g[2]));
  return false;
}

/** True for any IP address (either kind) that isn't on the public internet. */
export function privateIp(ip) {
  const kind = net.isIP(ip);
  if (kind === 4) return privateV4(ip);
  if (kind === 6) return privateV6(ip);
  return true;
}

const refuse = (reason) => ({ ok: false, reason });
const LOCAL = 'Refused: agents can only read public web pages, never this Mac or the home network.';

/**
 * Check a web address before WebFetch reads it. `lookup` is dns.promises.lookup (a stand-in in tests,
 * so no test needs the internet). Resolves { ok: true, url } or { ok: false, reason }.
 */
export async function checkWebAddress(raw, { lookup = dns.promises.lookup } = {}) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 2000) return refuse('Refused: no usable web address.');
  let u;
  try { u = new URL(raw.trim()); } catch { return refuse('Refused: that isn\'t a web address.'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return refuse('Refused: only ordinary http and https web pages can be read.');
  if (u.username || u.password) return refuse('Refused: web addresses with a name or password in them can\'t be read.');
  const host = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (!host) return refuse('Refused: no usable web address.');
  if (net.isIP(host)) return privateIp(host) ? refuse(LOCAL) : { ok: true, url: u.href };
  if (!host.includes('.') || LOCAL_NAMES.test(host)) return refuse(LOCAL);
  // Hex-looking or numeric names the parser didn't already turn into an address are refused outright.
  if (/^[0-9.]+$/.test(host) || /^0x/i.test(host)) return refuse(LOCAL);
  let found;
  try { found = await lookup(host, { all: true, verbatim: true }); } catch { return refuse('Refused: that site couldn\'t be found.'); }
  const addrs = (Array.isArray(found) ? found : [found]).map((a) => (typeof a === 'string' ? a : a?.address)).filter(Boolean);
  if (!addrs.length || addrs.some(privateIp)) return refuse(LOCAL);
  return { ok: true, url: u.href };
}
