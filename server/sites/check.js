// "Check my site" (docs/website-agents-plan.md, "Approved 2026-12-20"): Jarvis builds its copy of the
// site, opens every page in Chrome without a window and checks it in code (crawl.js, free), Haiku page
// readers look at each page's words (scouts.js), and Jarvis shows a numbered list of at most 8 things
// and says a short summary. "Fix 1 and 3" then starts a normal website job for those (tools/sites.js).
//
// Read only: nothing is changed, in the copy or the site. Same fences as website jobs: the copy, its
// install and build and the file server run in the macOS sandbox; one job or check at a time; Stop,
// a time limit, the $ per check limit (Settings) and the monthly limit. Always: the file server and
// Chrome stop and the job folder is deleted. The list is kept in memory only, until the next check;
// Activity keeps the site, how many pages and findings, and the cost.

import path from 'node:path';
import { failReason } from '../screen/shared.js';
import { SITE_CHECK_DOLLARS, SITE_CHECK_MODEL, SITE_CHECK_MINUTES } from './limits.js';
import { createCopyTools, CopyFail } from './copy.js';
import { startPreview } from './preview.js';
import { crawlSite as realCrawl, findingsFrom } from './crawl.js';
import { readAndRank as realReadAndRank } from './scouts.js';
import { sandboxAvailable } from './sandbox.js';
import { costLine } from './jobs.js';

const money = (d) => `$${Number.isInteger(d) ? d : d.toFixed(2)}`;
const STRIP = (site, what) => `Website check · ${site}${what ? ` · ${what}` : ''}`;
const plural = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

export const CHECK_LINES = {
  start: (name) => `I'm checking ${name}: building it and opening every page. This takes a minute or two.`,
  reading: 'Now reading the pages.',
  none: (name, pages) => `I checked ${plural(pages, 'page')} of ${name} and found nothing to fix.`,
  found: (name, pages, k) => `I checked ${plural(pages, 'page')} of ${name} and found ${plural(k, 'thing')}.`,
  top: (item) => `The top one: ${item}`,
  howToFix: 'The list is on screen. Say fix and the numbers you want, like fix 1 and 3, or fix all.',
  stop: 'Stopped the check, as you asked.',
  time: (m) => `I stopped the check: it took longer than ${m} minutes.`,
  spend: 'I stopped the check: this month’s spending limit is reached.',
  build: 'The site didn’t build, so I couldn’t check its pages.',
  install: 'I couldn’t set up the site’s packages, so I couldn’t check it.',
  browser: 'I couldn’t open the site’s pages to check them.',
  sandbox: 'I couldn’t start the locked-down space I check sites in on this Mac, so I didn’t start.',
  failed: 'Something went wrong on my side, so I stopped the check.',
  busy: 'I’m already working on a website. Say stop first if you want something else.',
  browserBusy: 'I’m busy in my browser window right now. Try again when that’s done.',
  noSites: 'You haven’t added any websites yet. Add one in Settings, under Websites.',
  noSite: (names) => `I don’t have a site called that. Your sites: ${names.join(', ')}.`,
};

class CheckEnd extends Error { constructor(outcome, reason, line) { super(reason); Object.assign(this, { outcome, reason, line }); } }
const STATES = { done: 'done', stopped: 'stopped', failed: 'failed' };

/** The summary the owner hears: how many things, the top one, how to fix them. (The top item is clipped.) */
export function checkSummary(name, pages, items) {
  if (!items.length) return CHECK_LINES.none(name, pages);
  const top = items[0].length > 140 ? `${items[0].slice(0, 139)}…` : items[0];
  return [CHECK_LINES.found(name, pages, items.length), CHECK_LINES.top(/[.!?]$/.test(top) ? top : `${top}.`), CHECK_LINES.howToFix].join(' ');
}

/**
 * @param store, run, jobsRoot, chromePath, makeClient, settings, spend, activity, logs: as for website jobs
 * @param otherBusy () => true while a website job runs (one job or check at a time)
 */
export function createSiteCheck({
  store, run, jobsRoot, chromePath, makeClient = () => null, settings = null, spend = null, activity = null, logs = null,
  isBrowserBusy = () => false, otherBusy = () => false, sandboxOk = sandboxAvailable, off = null, serve = startPreview,
  crawl = realCrawl, readAndRank = realReadAndRank, now = Date.now,
  timers = { set: (f, ms) => setTimeout(f, ms), clear: (t) => clearTimeout(t), every: (f, ms) => setInterval(f, ms), stop: (t) => clearInterval(t) },
} = {}) {
  let current = null;
  let last = null;           // { site, items }: the last check's list, until the next check
  let seq = 0;
  const { makeWorkCopy, install, build, removeJobDir } = createCopyTools({ run, logs });

  const cap = () => settings?.get?.()?.siteCheckDollars || SITE_CHECK_DOLLARS;
  function monthLeft() {
    const v = spend?.view?.();
    if (!v || v.state === 'override') return Infinity;
    return Math.max(0, v.limit - v.total);
  }
  function checkStop(job) {
    if (!job.abort.signal.aborted) return;
    const why = job.abort.signal.reason;
    if (why === 'time') throw new CheckEnd('stopped', 'time', CHECK_LINES.time(SITE_CHECK_MINUTES));
    if (why === 'spend') throw new CheckEnd('stopped', 'spend', CHECK_LINES.spend);
    throw new CheckEnd('stopped', why === 'interrupted' ? 'interrupted' : 'stop-button', CHECK_LINES.stop);
  }

  async function work(job, site, emit, say) {
    say(CHECK_LINES.start(site.name));
    emit({ type: 'screen', kind: 'started', text: STRIP(site.name, 'building it') });
    // The committed version of the site, built as for a job (unsaved changes in its folder don't matter here).
    try { await makeWorkCopy(job, site, { requireClean: false }); } catch (err) {
      if (err instanceof CopyFail) throw new CheckEnd('failed', err.reason, CHECK_LINES.failed);
      throw err;
    }
    checkStop(job);
    if (!(await install(job))) { checkStop(job); throw new CheckEnd('failed', 'install', CHECK_LINES.install); }
    checkStop(job);
    const dir = await build(job);
    checkStop(job);
    if (!dir) throw new CheckEnd('failed', 'build', CHECK_LINES.build);

    emit({ type: 'screen', kind: 'step', text: STRIP(site.name, 'opening every page') });
    job.server = await serve(dir);
    let found;
    try {
      found = await crawl({ url: job.server.url, chromePath, workDir: job.dir, logs, signal: job.abort.signal });
    } catch (err) {
      checkStop(job);
      logs?.error('sites', `the site check couldn't open the pages (${failReason(err)})`);
      throw new CheckEnd('failed', 'crawl', CHECK_LINES.browser);
    }
    checkStop(job);
    const pagesOk = found.pages.filter((p) => p.status === 'ok' && !p.file);
    job.facts.pages = pagesOk.length;
    const findings = findingsFrom(found);

    say(CHECK_LINES.reading);
    emit({ type: 'screen', kind: 'step', text: STRIP(site.name, 'reading the pages') });
    const out = await readAndRank({
      client: makeClient(), model: SITE_CHECK_MODEL, pages: pagesOk, findings, budget: Math.min(cap(), monthLeft()),
      spend, logs, signal: job.abort.signal, allowed: () => !spend?.blocked?.(),
    });
    job.dollars += out.dollars;
    checkStop(job);
    const items = out.items;
    job.facts.findings = items.length;
    last = { site: site.name, items };
    const notes = ['External links (to other websites) weren’t checked.'];
    if (found.cut) notes.push(`Only the first ${found.pages.length} pages were opened.`);
    if (out.cut) notes.push(`Not every page’s words were read: the check reached its ${money(cap())} limit.`);
    emit({ type: 'site', kind: 'findings', site: site.name, items, pages: pagesOk.length, notes, cost: { total: Math.round(job.dollars * 10000) / 10000 } });
    return { outcome: 'done', reason: items.length ? 'found' : 'nothing', line: checkSummary(site.name, pagesOk.length, items),
      record: items.length ? `Checked ${plural(pagesOk.length, 'page')}, found ${plural(items.length, 'thing')}.` : `Checked ${plural(pagesOk.length, 'page')}, nothing to fix.` };
  }

  return {
    get running() { return !!current; },
    /** The last check's list ({ site, items }), or null. Kept in memory only, until the next check. */
    last() { return last; },

    /** Run one check for the chat tool. Resolves { outcome, reason, line, said, items, dollars }. */
    async run(siteName, { emit = () => {}, say = () => {}, signal = null } = {}) {
      const notReady = off?.();
      if (notReady) return { outcome: 'unavailable', reason: 'windows', line: notReady };
      if (current || otherBusy()) return { outcome: 'busy', reason: 'busy', line: CHECK_LINES.busy };
      const sites = store.list();
      if (!sites.length) return { outcome: 'no-site', reason: 'no-sites', line: CHECK_LINES.noSites };
      const site = store.find(siteName) || (sites.length === 1 && !String(siteName || '').trim() ? sites[0] : null);
      if (!site) return { outcome: 'no-site', reason: 'no-site', line: CHECK_LINES.noSite(sites.map((s) => s.name)) };
      if (isBrowserBusy()) return { outcome: 'busy', reason: 'browser-busy', line: CHECK_LINES.browserBusy };
      if (!sandboxOk()) return { outcome: 'failed', reason: 'sandbox', line: CHECK_LINES.sandbox };
      if (spend?.blocked?.()) return { outcome: 'stopped', reason: 'spend', line: CHECK_LINES.spend };

      const id = `c${now().toString(36)}${++seq}`;
      const dir = path.join(jobsRoot, id);
      const job = { id, dir, work: path.join(dir, 'work'), index: path.join(dir, 'index'), abort: new AbortController(), server: null, dollars: 0, facts: { pages: 0, findings: 0 } };
      current = job;
      last = null;                       // a new check replaces the old list, even if it doesn't finish
      const onOuter = () => job.abort.abort('interrupted');
      if (signal?.aborted) onOuter(); else signal?.addEventListener('abort', onOuter, { once: true });
      const startedAt = now();
      const timeTimer = timers.set(() => job.abort.abort('time'), SITE_CHECK_MINUTES * 60_000);
      const spendWatch = timers.every(() => { if (spend?.blocked?.()) job.abort.abort('spend'); }, 3000);
      let result;
      try {
        result = await work(job, site, emit, say);
      } catch (err) {
        if (err instanceof CheckEnd) result = { outcome: err.outcome, reason: err.reason, line: err.line };
        else {
          try { checkStop(job); } catch (end) { if (end instanceof CheckEnd) result = { outcome: end.outcome, reason: end.reason, line: end.line }; }
          if (!result) {
            logs?.error('sites', `the site check failed (${failReason(err)})`);
            result = { outcome: 'failed', reason: 'error', line: CHECK_LINES.failed };
          }
        }
      } finally {
        timers.clear(timeTimer);
        timers.stop(spendWatch);
        signal?.removeEventListener?.('abort', onOuter);
        try { await job.server?.close(); } catch { /* already closed */ }
        try { removeJobDir(jobsRoot, job); } catch (err) { logs?.error('sites', `tidying up the check failed (${failReason(err)})`); }
        current = null;
      }
      const dollars = Math.round(job.dollars * 100) / 100;
      const said = job.dollars > 0 ? `${result.line} ${costLine(job.dollars)}` : result.line;
      emit({ type: 'screen', kind: result.outcome === 'done' ? 'done' : 'stopped', line: said });
      // Activity: the site, counts and the cost; never the list itself (it can quote the site's words).
      activity?.record({
        id: job.id, kind: 'site-check', proposedAt: startedAt, endedAt: now(), state: STATES[result.outcome] || 'failed',
        facts: { site: site.name }, pages: job.facts.pages, findings: job.facts.findings, dollars, reason: result.reason,
        line: result.record || result.line,
      });
      logs?.event?.({ type: 'site-check', outcome: result.outcome, reason: result.reason, ms: now() - startedAt, dollars, pages: job.facts.pages, findings: job.facts.findings });
      return { outcome: result.outcome, reason: result.reason, line: result.line, said, items: last?.items || [], dollars };
    },

    /** The Stop button, Esc, or "stop". True if a check was running. */
    stop() {
      if (!current) return false;
      current.abort.abort('stop');
      return true;
    },
  };
}
