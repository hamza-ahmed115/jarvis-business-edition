// "Check my site", part 1 (free, in code): open every page of the built site copy in Chrome without a
// window (headless, a throwaway profile in the check's job folder, driven over the private DevTools pipe)
// at laptop and phone width, and look for problems a visitor or Google would notice:
//   broken internal links (the page shows the site's "not found" page, or the file is missing), errors
//   while a page loads, missing page titles and descriptions, the same title on several pages, images
//   without a description (alt), pages wider than a phone, and links or buttons too small to tap.
// External links aren't followed (the check doesn't go on the internet for them).
//
// The site is served by the sandboxed file server (preview.js); its own code runs inside Chrome's sandbox.
// findingsFrom() is pure (tested with fixture pages); crawlSite() needs Chrome.

import path from 'node:path';
import { launchChrome, createCdp } from '../screen/chrome-hands.js';

export const CRAWL_SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
export const MAX_PAGES = 25;
const MAX_TEXT = 4000;           // characters of a page's visible text kept for the page readers
const TAP_MIN = 24;              // px: WCAG 2.2's smallest comfortable target, both ways

/** A page path as the crawl keys it: no query or #part, no trailing "/" (except the home page). */
export function routeOf(href, origin) {
  let u;
  try { u = new URL(href, origin); } catch { return null; }
  if (u.origin !== origin) return null;
  let p = decodeURIComponent(u.pathname || '/');
  if (p.length > 1) p = p.replace(/\/+$/, '');
  if (/\/index\.html?$/i.test(p)) p = p.replace(/\/index\.html?$/i, '') || '/';
  return p;
}
/** A link to a file (an image, a PDF), not a page: checked by asking the server for it. */
const isFile = (route) => /\.[a-z0-9]{1,8}$/i.test(route) && !/\.html?$/i.test(route);

// Runs in the page: what the checks need, as plain data.
const READ_PAGE = `(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const links = [...document.querySelectorAll('a[href]')].map((a) => a.href);
  const imgs = [...document.querySelectorAll('img')].filter((i) => !i.hasAttribute('alt'));
  const h1 = document.querySelector('h1');
  return {
    title: (document.title || '').trim(),
    description: (document.querySelector('meta[name="description"]')?.getAttribute('content') || '').trim(),
    h1: h1 ? h1.innerText.trim().slice(0, 200) : '',
    links,
    imgsNoAlt: imgs.length,
    imgSamples: imgs.slice(0, 3).map((i) => (i.getAttribute('src') || '').split('/').pop().slice(0, 60)),
    text: (document.body?.innerText || '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, ${MAX_TEXT}),
    tiny: [...document.querySelectorAll('a[href], button, [role="button"], input:not([type="hidden"]), select')]
      .filter((el) => vis(el)).filter((el) => { const r = el.getBoundingClientRect(); return r.width < ${TAP_MIN} && r.height < ${TAP_MIN}; }).length,
    overflow: (() => {
      // Wider than the screen only counts if a visitor can really scroll sideways (a page that hides its
      // overflow doesn't). clientWidth is the page's own width (innerWidth can grow when a phone zooms out).
      const wide = Math.max(document.documentElement.scrollWidth, document.body?.scrollWidth || 0) > document.documentElement.clientWidth + 1;
      if (!wide) return false;
      const hides = (el) => el && /hidden|clip/.test(getComputedStyle(el).overflowX);
      return !hides(document.documentElement) && !hides(document.body);
    })(),
  };
})()`;

const clean = (s, n = 200) => String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const sameText = (a, b) => clean(a, 600) === clean(b, 600);

/**
 * Crawl the site at `url` (the sandboxed preview server). Resolves
 * { pages: [{ route, from, status: 'ok'|'not-found'|'missing'|'failed', title, description, h1, text,
 *    errors: [..], imgsNoAlt, imgSamples, overflow, tiny }], external, notFoundKnown, cut }.
 */
export async function crawlSite({ url, chromePath, workDir, logs = null, launch = launchChrome, fetchImpl = fetch,
  maxPages = MAX_PAGES, settleMs = 1200, signal = null }) {
  const origin = new URL(url).origin;
  const profileDir = path.join(workDir, 'chrome-check');
  let cdp = null;
  const result = { pages: [], external: 0, notFoundKnown: false, cut: false };
  try {
    cdp = createCdp(launch({ chromePath, profileDir, extraArgs: ['--headless=new', '--hide-scrollbars', '--disable-gpu', '--disable-extensions', '--disable-sync'] }));
    const page = await firstPage(cdp);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: page, flatten: true });
    // Errors while a page loads: uncaught errors, console.error, failed loads Chrome reports.
    let bucket = [];
    cdp.on((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.exceptionThrown') bucket.push(clean(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text, 160));
      else if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') bucket.push(clean((m.params.args || []).map((a) => a.value ?? a.description ?? '').join(' '), 160));
      else if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error') bucket.push(clean(m.params.entry.text, 160));
    });
    for (const d of ['Page.enable', 'Runtime.enable', 'Log.enable']) await cdp.send(d, {}, sessionId);
    const size = (s) => cdp.send('Emulation.setDeviceMetricsOverride', { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.width < 600 }, sessionId);
    const visit = async (route) => {
      bucket = [];
      const loaded = new Promise((resolve) => {
        const off = cdp.on((m) => { if (m.sessionId === sessionId && m.method === 'Page.loadEventFired') { off(); resolve(); } });
        setTimeout(() => { off(); resolve(); }, 15_000);
      });
      await cdp.send('Page.navigate', { url: new URL(route, origin).href }, sessionId, 20_000);
      await loaded;
      await new Promise((r) => setTimeout(r, settleMs));
      const out = await cdp.send('Runtime.evaluate', { expression: READ_PAGE, returnByValue: true }, sessionId, 10_000);
      return { info: out?.result?.value || {}, errors: [...new Set(bucket.filter(Boolean))].slice(0, 5) };
    };

    await size(CRAWL_SIZES.desktop);
    // The site's own "not found" page, to recognise broken links by: a page that surely doesn't exist.
    const home = await visit('/');
    const probe = await visit(`/jarvis-check-no-such-page-${Date.now().toString(36)}`);
    result.notFoundKnown = !sameText(probe.info.text, home.info.text);
    // If the made-up page shows the home page, the site sends unknown addresses home: then a page other
    // than "/" that is the home page word for word isn't a real page either.
    const looksNotFound = (info) => sameText(info.text, (result.notFoundKnown ? probe : home).info.text)
      || /\b404\b|page not found|not found/i.test(`${info.title} ${info.h1}`);

    const queue = [{ route: '/', from: null }];
    const seen = new Set(['/']);
    while (queue.length) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const { route, from } = queue.shift();
      if (result.pages.length >= maxPages) { result.cut = true; break; }
      // Is it there at all? (The file server answers 404 for a missing file; a site's own pages always load.)
      let there = false;
      try {
        const r = await fetchImpl(new URL(route, origin).href, { signal: AbortSignal.timeout(10_000) });
        there = r.ok;
        await r.body?.cancel?.();
      } catch { /* missing */ }
      if (isFile(route) || !there) {
        result.pages.push({ route, from, status: there ? 'ok' : 'missing', file: isFile(route), errors: [] });
        continue;
      }
      let v;
      try { v = route === '/' ? home : await visit(route); } catch (err) {
        if (signal?.aborted) throw err;
        result.pages.push({ route, from, status: 'failed', errors: [] });
        continue;
      }
      const info = v.info;
      const status = route !== '/' && looksNotFound(info) ? 'not-found' : 'ok';
      result.pages.push({ route, from, status, title: clean(info.title), description: clean(info.description, 300), h1: clean(info.h1),
        text: String(info.text || ''), errors: v.errors, imgsNoAlt: info.imgsNoAlt || 0, imgSamples: info.imgSamples || [] });
      if (status !== 'ok') continue;
      for (const href of info.links || []) {
        if (/^(mailto|tel|sms|javascript):/i.test(href)) continue;
        const r = routeOf(href, origin);
        if (r === null) { if (/^https?:/i.test(href)) result.external += 1; continue; }
        if (!seen.has(r)) { seen.add(r); queue.push({ route: r, from: route }); }
      }
    }

    // The same pages at phone width: wider than the screen? links and buttons too small to tap?
    await size(CRAWL_SIZES.phone);
    for (const p of result.pages) {
      if (p.status !== 'ok' || p.file) continue;
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      try {
        const v = await visit(p.route);
        p.overflow = !!v.info.overflow;
        p.tiny = v.info.tiny || 0;
        for (const e of v.errors) if (!p.errors.includes(e) && p.errors.length < 5) p.errors.push(e);
      } catch (err) { if (signal?.aborted) throw err; }
    }
    return result;
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    logs?.error('sites', `the site check's browser failed (${err?.code || err?.name || 'error'})`);
    throw Object.assign(new Error('crawl failed'), { code: 'CRAWL' });
  } finally {
    await closeChrome(cdp);
  }
}

// ---------------------------------------------------------------- findings (pure)

/** What each kind of problem is called, most serious first. */
export const FINDING_ORDER = ['broken-link', 'page-error', 'phone-overflow', 'no-title', 'img-no-alt', 'duplicate-title', 'no-description', 'small-tap'];
const pageName = (route) => (route === '/' ? 'the home page' : route);
const list = (routes, n = 3) => `${routes.slice(0, n).map(pageName).join(', ')}${routes.length > n ? ` and ${routes.length - n} more` : ''}`;
const plural = (k, one, many) => (k === 1 ? one : many);

/**
 * The crawl's problems as plain one-line findings, most serious first: [{ kind, text, pages }].
 * Grouped by kind so one problem on many pages is one line. Plain words: no code, no error text.
 */
export function findingsFrom(crawl) {
  const pages = crawl.pages || [];
  const ok = pages.filter((p) => p.status === 'ok' && !p.file);
  const out = [];
  const broken = pages.filter((p) => p.status === 'not-found' || p.status === 'missing' || p.status === 'failed');
  for (const p of broken.slice(0, 5)) {
    const where = p.from ? ` (linked from ${pageName(p.from)})` : '';
    out.push({ kind: 'broken-link', pages: [p.route], text: p.file ? `The link to the file ${p.route}${where} is broken: the file isn't there.` : `The link to ${p.route}${where} is broken: that page doesn't exist.` });
  }
  const errs = ok.filter((p) => (p.errors || []).length);
  if (errs.length) out.push({ kind: 'page-error', pages: errs.map((p) => p.route), text: errs.length === 1 ? `${cap(pageName(errs[0].route))} has errors while loading, which can break parts of it.` : `${errs.length} pages have errors while loading, which can break parts of them (${list(errs.map((p) => p.route))}).` });
  const wide = ok.filter((p) => p.overflow);
  if (wide.length) out.push({ kind: 'phone-overflow', pages: wide.map((p) => p.route), text: wide.length === 1 ? `${cap(pageName(wide[0].route))} is wider than a phone screen, so it scrolls sideways.` : `${wide.length} pages are wider than a phone screen, so they scroll sideways (${list(wide.map((p) => p.route))}).` });
  const noTitle = ok.filter((p) => !p.title);
  if (noTitle.length) out.push({ kind: 'no-title', pages: noTitle.map((p) => p.route), text: `${noTitle.length} ${plural(noTitle.length, 'page has', 'pages have')} no page title, the name shown in the browser tab and on Google (${list(noTitle.map((p) => p.route))}).` });
  const imgs = ok.filter((p) => p.imgsNoAlt > 0);
  const imgCount = imgs.reduce((a, p) => a + p.imgsNoAlt, 0);
  if (imgCount) out.push({ kind: 'img-no-alt', pages: imgs.map((p) => p.route), text: `${imgCount} ${plural(imgCount, 'image has', 'images have')} no description for people using screen readers (${list(imgs.map((p) => p.route))}).` });
  const byTitle = new Map();
  for (const p of ok) if (p.title) byTitle.set(p.title, [...(byTitle.get(p.title) || []), p.route]);
  const dupes = [...byTitle.entries()].filter(([, r]) => r.length > 1);
  if (dupes.length) {
    const [title, routes] = dupes.sort((a, b) => b[1].length - a[1].length)[0];
    out.push({ kind: 'duplicate-title', pages: routes, text: `${routes.length} pages share the same title "${clean(title, 60)}", so Google and browser tabs can't tell them apart (${list(routes)}).` });
  }
  const noDesc = ok.filter((p) => !p.description);
  if (noDesc.length) out.push({ kind: 'no-description', pages: noDesc.map((p) => p.route), text: `${noDesc.length} ${plural(noDesc.length, 'page has', 'pages have')} no description for Google's search results (${list(noDesc.map((p) => p.route))}).` });
  const tiny = ok.filter((p) => p.tiny > 0);
  const tinyCount = tiny.reduce((a, p) => a + p.tiny, 0);
  if (tinyCount) out.push({ kind: 'small-tap', pages: tiny.map((p) => p.route), text: `${tinyCount} ${plural(tinyCount, 'link or button is', 'links or buttons are')} very small to tap on a phone (${list(tiny.map((p) => p.route))}).` });
  return out.sort((a, b) => FINDING_ORDER.indexOf(a.kind) - FINDING_ORDER.indexOf(b.kind));
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------- Chrome helpers

async function closeChrome(cdp) {
  if (!cdp || cdp.closed) return;
  const gone = new Promise((resolve) => { const off = cdp.on((m) => { if (m.method === '__closed') { off(); resolve(); } }); setTimeout(resolve, 5000); });
  cdp.send('Browser.close', {}, undefined, 5000).catch(() => {});
  await gone;
  try { cdp.kill(); } catch { /* gone already */ }
}

async function firstPage(cdp) {
  for (let i = 0; i < 20; i += 1) {
    const { targetInfos = [] } = await cdp.send('Target.getTargets');
    const page = targetInfos.find((t) => t.type === 'page');
    if (page) return page.targetId;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw Object.assign(new Error('no page'), { code: 'NO_PAGE' });
}
