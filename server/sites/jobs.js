// Website jobs' front desk (docs/website-agents-plan.md): one job at a time, Stop, the limits, the
// spoken progress lines, the before/after preview, "Keep these changes. Okay?", and the Activity row.
//
// A job, step by step:
//   1. a fresh work copy of the site (its committed files, checked out by Jarvis's git with an index of
//      the job's own) in business-data/site-jobs/<id>/work; the site's own folder is not touched until the owner says okay;
//   2. Jarvis installs the site's packages (their install scripts never run) and builds the "before";
//   3. one planning call picks the team (server/sites/team.js), and the team works in the copy with the
//      Agent SDK, locked down in code (server/sites/runner.js, policy.js);
//   4. the changed files are checked again (nothing read-only or secret), the "after" is built, served on
//      127.0.0.1 and opened in Jarvis's browser, with before/after pictures (laptop and phone) in the window;
//   5. Jarvis asks aloud "Keep these changes. Okay?" (answered by voice or typing, judged in code, as for
//      screen tasks). Okay: the changes become one Git commit in the site (the message is the request), so
//      they can be undone. No, no answer, Stop or any failure: the copy is thrown away, the site is unchanged.
//   6. Always: the preview server stops and the job folder (with the work copy) is deleted.
//
// Everything the team touched is untrusted. Every program Jarvis runs on it (git, npm install and build,
// the preview server) runs in the macOS sandbox (sandbox.js, through exec.js): writes only in the job's
// folder, no home folder, no .env, network only to npm's registry for the install. git is always told
// which repository to use (the site copy's own .git, which the team can't reach), never finds one itself.
//
// Spoken lines are Jarvis's own fixed words (and the owner's own site name), never text from the site or Claude.
// Activity keeps the request, the team's roles, the cost, the outcome and how many files changed; never code.
// Never: publish, push, add remotes, upload, or touch anything outside business-data/sites and business-data/site-jobs.

import fs from 'node:fs';
import path from 'node:path';
import { classifyAnswer } from '../screen/answer.js';
import { failReason } from '../screen/shared.js';
import { SITE_DOLLARS, SITE_MINUTES, SITE_MODEL, SITE_WORKER_MODEL, SITE_CONFIRM_MS } from './limits.js';
import { ROLES, teamWords, planTeam as realPlanTeam } from './team.js';
import { runAgents as realRunAgents, loadSdkQuery } from './runner.js';
import { isReadOnlyPath, hasSecretPart } from './policy.js';
import { startPreview, takeShot, SHOT_SIZES } from './preview.js';
import { sandboxAvailable } from './sandbox.js';
import { claudeCost, priceModel } from '../prices.js';
import { replaceFile, removeOptions } from '../windows.js';
import { createCopyTools, CopyFail } from './copy.js';

const money = (d) => `$${Number.isInteger(d) ? d : d.toFixed(2)}`;

/** What a job or check cost, as Jarvis says it: "42 cents", "$1.37", "less than a cent". */
export function costWords(dollars) {
  const d = Number(dollars) || 0;
  if (d < 0.005) return 'less than a cent';
  const cents = Math.round(d * 100);
  if (cents < 100) return `${cents} cent${cents === 1 ? '' : 's'}`;
  return `$${(cents / 100).toFixed(2)}`;
}
/** A job's cost in parts: planning, the lead, the team members, and by model. */
export function costSplit(job) {
  const c = job.cost || {};
  const r = (d) => Math.round((Number(d) || 0) * 10000) / 10000;
  return {
    total: r(job.dollars), plan: r(c.plan), lead: r((c.lead || 0) + (c.other || 0)), team: r(c.team),
    byModel: Object.fromEntries(Object.entries(c.byModel || {}).map(([m, d]) => [m, r(d)])),
  };
}
/** The sentence added to the last line: "That cost 42 cents." (nothing when nothing was spent). */
export const costLine = (dollars) => ((Number(dollars) || 0) > 0 ? `That cost ${costWords(dollars)}.` : '');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------- Jarvis's words

export const SITE_LINES = {
  start: (name) => `I'm on it. Getting a copy of ${name} ready.`,
  team: (roles) => `I've picked a team: ${teamWords(roles)}.`,
  onIt: (role) => `${cap(ROLES[role].spoken)} is on it.`,
  building: 'The team has finished. Building the new version to show you.',
  ask: 'The before and after are on screen. Keep these changes. Okay?',
  again: 'Sorry, okay or no?',
  kept: 'Saved. The site has the changes now, with a save point so they can be undone.',
  discarded: 'OK, I threw those changes away. The site is as it was.',
  timeout: 'No answer for 2 minutes, so I threw those changes away. The site is as it was.',
  unchanged: 'The team finished without changing anything, so the site is as it was.',
  stop: 'Stopped, as you asked. The site is unchanged.',
  time: (m) => `I stopped: that took longer than ${m} minutes. The site is unchanged.`,
  money: (d) => `I stopped: this job reached its ${d} limit. The site is unchanged.`,
  spend: 'I stopped: this month’s spending limit is reached. The site is unchanged.',
  build: 'The new version didn’t build, so I threw it away. The site is unchanged.',
  install: 'I couldn’t set up the site’s packages, so I stopped. The site is unchanged.',
  protected: 'The team changed a file it isn’t allowed to change, so I threw the changes away. The site is unchanged.',
  dirty: 'The site’s folder has changes that aren’t saved yet, so I didn’t start.',
  save: 'I couldn’t save the changes into the site, so it’s unchanged.',
  claude: 'I couldn’t reach Claude, so I stopped. The site is unchanged.',
  sandbox: 'I couldn’t start the locked-down space the team works in on this Mac, so I didn’t start. The site is unchanged.',
  siteChanged: 'The site’s folder changed while the team worked, so I didn’t save over it. The site is as you left it.',
  failed: 'Something went wrong on my side, so I stopped. The site is unchanged.',
  busy: 'I’m already working on a website. Say stop first if you want something else.',
  browserBusy: 'I’m busy in my browser window right now. Try again when that’s done.',
  noSites: 'You haven’t added any websites yet. Add one in Settings, under Websites.',
  noSite: (names) => `I don’t have a site called that. Your sites: ${names.join(', ')}.`,
};
const STRIP = (site, what) => `Website job · ${site}${what ? ` · ${what}` : ''}`;

/** A Git commit message from the owner's request: one line, plain. */
export function commitMessage(request) {
  const t = String(request || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (t.length > 200 ? `${t.slice(0, 199)}…` : t) || 'Website change from Jarvis';
}

class JobEnd extends Error { constructor(outcome, reason, line) { super(reason); Object.assign(this, { outcome, reason, line }); } }
const STATES = { kept: 'kept', discarded: 'discarded', unchanged: 'unchanged', stopped: 'stopped', failed: 'failed' };

/**
 * @param store      the site store (server/sites/store.js)
 * @param run        the fenced command runner (server/sites/exec.js)
 * @param jobsRoot   business-data/site-jobs (or business-data/test-mode/site-jobs)
 * @param getQuery   () => Promise<the SDK's query function> (a pretend one in tests and test mode)
 * @param makeClient () => an Anthropic client for the planning call, or null (no key)
 * @param getApiKey  () => the Claude key Jarvis loaded from its environment (passed to the SDK's process)
 * @param hands      Jarvis's browser (open, navigate) for the preview
 * @param isBrowserBusy () => true while a screen task uses Jarvis's browser
 * @param otherBusy  () => true while a site check runs (one website job or check at a time)
 */
export function createSiteJobs({
  store, run, jobsRoot, getQuery = loadSdkQuery, makeClient = () => null, getApiKey = () => null, hands = null,
  settings = null, spend = null, activity = null, logs = null, chromePath, isBrowserBusy = () => false,
  planTeam = realPlanTeam, runAgents = realRunAgents, serve = startPreview, shoot = null, now = Date.now, sandboxOk = sandboxAvailable, off = null,
  otherBusy = () => false,
  confirmMs = SITE_CONFIRM_MS, timers = { set: (f, ms) => setTimeout(f, ms), clear: (t) => clearTimeout(t), every: (f, ms) => setInterval(f, ms), stop: (t) => clearInterval(t) },
} = {}) {
  let current = null;
  let seq = 0;
  const takePicture = shoot || ((url, s, dir) => takeShot({ chromePath, url, width: s.width, height: s.height, workDir: dir, logs }));

  function limits() {
    const s = settings?.get?.() || {};
    return { maxDollars: s.siteDollars || SITE_DOLLARS, maxMinutes: s.siteMinutes || SITE_MINUTES, model: SITE_MODEL, workerModel: SITE_WORKER_MODEL };
  }
  /** Dollars left this month before the monthly limit (Infinity after "Continue this month anyway"). */
  function monthLeft() {
    const v = spend?.view?.();
    if (!v || v.state === 'override') return Infinity;
    return Math.max(0, v.limit - v.total);
  }

  /** The question has been said aloud; wait for the owner's answer, 2 minutes, or a stop. Same flow as screen tasks. */
  function askOwner(job, emit, say) {
    return new Promise((resolve) => {
      const id = `w${++seq}`;
      const finish = (answer, how = null) => {
        if (job.pending?.id !== id) return;
        timers.clear(job.pending.timer);
        job.pending = null;
        emit({ type: 'screen', kind: 'confirmed', id, answer, text: STRIP(job.siteName, answer === 'approve' ? 'saving' : 'tidying up') });
        resolve({ answer, how });
      };
      const ask = (spoken = SITE_LINES.ask) => emit({ type: 'screen', kind: 'confirm', id, line: 'Keep these changes. Okay?', spoken, remainingMs: confirmMs });
      job.pending = { id, resolve: finish, unclear: 0, timer: timers.set(() => finish('timeout'), confirmMs), say, ask };
      if (job.abort.signal.aborted) { finish('stopped'); return; }
      ask();
    });
  }

  /** Stop if Stop, the time limit or the monthly limit has ended the job. */
  function checkStop(job, lim) {
    if (!job.abort.signal.aborted) return;
    const why = job.abort.signal.reason;
    if (why === 'time') throw new JobEnd('stopped', 'time', SITE_LINES.time(lim.maxMinutes));
    if (why === 'spend') throw new JobEnd('stopped', 'spend', SITE_LINES.spend);
    if (why === 'money') throw new JobEnd('stopped', 'money', SITE_LINES.money(money(lim.maxDollars)));
    throw new JobEnd('stopped', why === 'interrupted' ? 'interrupted' : 'stop-button', SITE_LINES.stop);
  }

  // The work copy, its install and build, and Jarvis's git (always told which repository): copy.js.
  const { gitDirOf, siteGit, workGit, plantedGit, makeWorkCopy, install, build, removeJobDir } = createCopyTools({ run, logs });
  const COPY_LINES = { 'site-dirty': SITE_LINES.dirty };

  /** Pictures of a served folder at both sizes: [{ size, src }] (missing ones left out). */
  async function pictures(job, dir, when) {
    const server = await serve(dir);
    try {
      const out = [];
      for (const s of SHOT_SIZES) {
        const src = await takePicture(server.url, s, job.dir);
        if (src) out.push({ when, size: s.size, src });
      }
      return out;
    } finally { await server.close(); }
  }

  /** The files the team changed (added, changed or removed), staged in the work copy. */
  async function changedFiles(job, site) {
    if (plantedGit(job.work)) throw new JobEnd('failed', 'planted-git', SITE_LINES.protected);
    // Installed packages and build output never count, even if the site's .gitignore forgot them.
    // (Naming them as exclusions in `git add` fails when .gitignore already has them, so unstage instead.)
    let r = await workGit(site, job, ['add', '-A']);
    if (r.code !== 0) throw new JobEnd('failed', 'git-add', SITE_LINES.failed);
    r = await workGit(site, job, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', 'node_modules', 'dist', 'build', 'out']);
    if (r.code !== 0) throw new JobEnd('failed', 'git-unstage', SITE_LINES.failed);
    r = await workGit(site, job, ['diff', '--cached', '--name-only', '-z', job.base]);
    if (r.code !== 0) throw new JobEnd('failed', 'git-diff', SITE_LINES.failed);
    return r.stdout.split('\0').filter(Boolean);
  }

  /** Steps 1 to 5. Returns { outcome, reason, line } (and fills job.facts). Throws JobEnd to stop. */
  async function work(job, site, request, emit, say) {
    const lim = job.lim;
    say(SITE_LINES.start(site.name));
    emit({ type: 'screen', kind: 'started', text: STRIP(site.name, 'getting ready') });

    // 1. The site must be saved as it is (its Git history is the undo), then a work copy of it.
    try { await makeWorkCopy(job, site); } catch (err) {
      if (err instanceof CopyFail) throw new JobEnd('failed', err.reason, COPY_LINES[err.reason] || SITE_LINES.failed);
      throw err;
    }
    checkStop(job, lim);

    // 2. Packages and the "before".
    if (!(await install(job))) { checkStop(job, lim); throw new JobEnd('failed', 'install', SITE_LINES.install); }
    checkStop(job, lim);
    let before = [];
    const beforeDir = await build(job);
    checkStop(job, lim);
    if (beforeDir) {
      // A built "before" is moved out of the copy so the team starts clean; a plain site is pictured in place.
      let shown = beforeDir;
      if (beforeDir !== job.work) { shown = path.join(job.dir, 'before'); replaceFile(beforeDir, shown); }
      before = await pictures(job, shown, 'before');
    }
    checkStop(job, lim);

    // 3. The team.
    const files = (await siteGit(site, ['ls-files'], job)).stdout.split('\n').filter(Boolean);
    const client = makeClient();
    if (!client) throw new JobEnd('failed', 'claude-key', SITE_LINES.claude);
    const plan = await planTeam({ client, model: lim.model, request, files, spend, logs, signal: job.abort.signal });
    job.dollars += plan.dollars || 0;
    job.cost.plan += plan.dollars || 0;
    job.facts.roles = plan.team.map((t) => t.role);
    job.facts.planned = !!plan.planned;
    checkStop(job, lim);
    say(SITE_LINES.team(job.facts.roles));
    emit({ type: 'screen', kind: 'step', text: STRIP(site.name, 'the team is working') });

    const budget = Math.min(lim.maxDollars - job.dollars, monthLeft());
    if (budget < 0.05) throw (monthLeft() < 0.05 ? new JobEnd('stopped', 'spend', SITE_LINES.spend) : new JobEnd('stopped', 'money', SITE_LINES.money(money(lim.maxDollars))));
    const query = await getQuery();
    // Counted as it goes (each model call's usage), so a stopped job's use still reaches the monthly meter,
    // and the job's own limit is checked against the running total, not only the SDK's final figure.
    let estimate = 0;
    // Who spent it: the lead, or the team members (lead vs workers in Activity and the preview).
    const onUsage = (m, usage, { worker = false } = {}) => {
      spend?.addClaude?.(m || lim.model, usage);
      const d = claudeCost(m || lim.model, usage);
      estimate += d;
      job.cost[worker ? 'team' : 'lead'] += d;
      const name = priceModel(m || lim.model);
      job.cost.byModel[name] = (job.cost.byModel[name] || 0) + d;
      if (job.dollars + estimate >= lim.maxDollars && !job.abort.signal.aborted) job.abort.abort('money');
    };
    const out = await runAgents({
      query, root: job.root, jobDir: job.dir, team: plan.team, model: lim.model, workerModel: lim.workerModel, maxBudgetUsd: budget, apiKey: getApiKey(),
      signal: job.abort.signal, request, logs, onUsage, gitDir: path.join(site.folder, '.git'), indexFile: job.index,
      onRole: (role) => { say(SITE_LINES.onIt(role)); emit({ type: 'screen', kind: 'step', text: STRIP(site.name, `${ROLES[role].spoken} is working`) }); },
    });
    // The SDK's final figure, where there is one, tops up what was counted along the way.
    if (out.subtype && out.dollars > estimate + 0.0001) {
      spend?.addClaudeReported?.(lim.model, { dollars: out.dollars - estimate });
      job.cost.other += out.dollars - estimate;     // calls the SDK counted that weren't seen as they went (compaction, say)
    }
    job.dollars += Math.max(out.subtype ? out.dollars : 0, estimate);
    job.facts.models = Object.fromEntries(plan.team.map((t) => [t.role, t.model === 'sonnet' ? 'sonnet' : 'haiku']));
    job.facts.refused = out.refused;
    checkStop(job, lim);
    if (out.subtype === 'error_max_budget_usd') throw new JobEnd('stopped', 'money', SITE_LINES.money(money(lim.maxDollars)));
    if (!out.subtype || (out.subtype !== 'success' && out.subtype !== 'error_max_turns') || out.isError) {
      throw new JobEnd('failed', `agents-${out.subtype || out.error || 'error'}`, SITE_LINES.claude);
    }

    // 4. What changed, checked again; then the "after".
    const changed = await changedFiles(job, site);
    job.facts.filesChanged = changed.length;
    if (!changed.length) return { outcome: 'unchanged', reason: 'no-changes', line: SITE_LINES.unchanged };
    for (const f of changed) {
      let link = false;
      try { link = fs.lstatSync(path.join(job.work, f)).isSymbolicLink(); } catch { /* removed */ }
      if (link || isReadOnlyPath(f) || hasSecretPart(f)) throw new JobEnd('failed', 'protected-file', SITE_LINES.protected);
    }
    say(SITE_LINES.building);
    emit({ type: 'screen', kind: 'step', text: STRIP(site.name, 'building the new version') });
    const afterDir = await build(job);
    checkStop(job, lim);
    if (!afterDir) throw new JobEnd('failed', 'build', SITE_LINES.build);
    const after = [];
    job.server = await serve(afterDir);
    for (const s of SHOT_SIZES) {
      const src = await takePicture(job.server.url, s, job.dir);
      if (src) after.push({ when: 'after', size: s.size, src });
    }
    checkStop(job, lim);
    emit({ type: 'site', kind: 'preview', site: site.name, images: [...before, ...after], cost: costSplit(job) });
    try { await hands?.open?.(); await hands?.navigate?.(job.server.url); } catch (err) { logs?.error('sites', `opening the preview failed (${failReason(err)})`); }

    // 5. The owner's answer.
    say(SITE_LINES.ask);
    const { answer, how } = await askOwner(job, emit, say);
    job.facts.answer = answer;
    if (how) job.facts.how = how;
    if (answer === 'stopped') checkStop(job, lim);
    if (answer === 'timeout') return { outcome: 'discarded', reason: 'confirm-timeout', line: SITE_LINES.timeout };
    if (answer !== 'approve') return { outcome: 'discarded', reason: 'confirm-cancel', line: SITE_LINES.discarded };
    if (job.abort.signal.aborted) checkStop(job, lim);

    // Okay: only if the site's folder is still exactly as the job found it. Then one commit (the staged
    // changes, on the site's own branch), and the site's folder is brought up to it.
    let r = await siteGit(site, ['status', '--porcelain'], null);
    const head = await siteGit(site, ['rev-parse', '--verify', 'HEAD'], null);
    if (r.code !== 0 || r.stdout.trim() || head.code !== 0 || head.stdout.trim() !== job.base) return { outcome: 'failed', reason: 'site-changed', line: SITE_LINES.siteChanged };
    if (plantedGit(job.work)) return { outcome: 'failed', reason: 'planted-git', line: SITE_LINES.protected };
    r = await run('git', ['commit', '-q', '-m', commitMessage(request)], { cwd: job.work, gitDir: gitDirOf(site), workTree: job.work, indexFile: job.index, write: [gitDirOf(site)] });
    if (r.code !== 0) return { outcome: 'failed', reason: 'commit', line: SITE_LINES.save };
    r = await siteGit(site, ['reset', '-q', '--hard'], null);
    if (r.code !== 0) return { outcome: 'failed', reason: 'update', line: SITE_LINES.save };
    return { outcome: 'kept', reason: 'kept', line: SITE_LINES.kept };
  }

  /** Step 6, always: stop the preview and remove the job folder (the work copy and its index are in it). */
  async function cleanUp(job) {
    try { await job.server?.close(); } catch { /* already closed */ }
    job.server = null;
    removeJobDir(jobsRoot, job);
  }

  return {
    get running() { return !!current; },

    /**
     * Run one job for the chat tool. `emit(ev)` page events, `say(line)` a short spoken line, `signal` the
     * reply's own abort (the owner talked over it or said stop). Resolves { outcome, reason, line, ... }.
     */
    async run(siteName, request, { emit = () => {}, say = () => {}, signal = null } = {}) {
      const notReady = off?.();
      if (notReady) return { outcome: 'unavailable', reason: 'windows', line: notReady };
      if (current || otherBusy()) return { outcome: 'busy', reason: 'busy', line: SITE_LINES.busy };
      const sites = store.list();
      if (!sites.length) return { outcome: 'no-site', reason: 'no-sites', line: SITE_LINES.noSites };
      const site = store.find(siteName);
      if (!site) return { outcome: 'no-site', reason: 'no-site', line: SITE_LINES.noSite(sites.map((s) => s.name)) };
      if (isBrowserBusy()) return { outcome: 'busy', reason: 'browser-busy', line: SITE_LINES.browserBusy };
      if (!sandboxOk()) return { outcome: 'failed', reason: 'sandbox', line: SITE_LINES.sandbox };
      if (spend?.blocked?.()) return { outcome: 'stopped', reason: 'spend', line: SITE_LINES.spend };
      if (!getApiKey()) return { outcome: 'failed', reason: 'claude-key', line: SITE_LINES.claude };

      const id = `j${now().toString(36)}${++seq}`;
      const dir = path.join(jobsRoot, id);
      const job = {
        id, dir, work: path.join(dir, 'work'), index: path.join(dir, 'index'), siteName: site.name, abort: new AbortController(),
        pending: null, made: false, server: null, dollars: 0, lim: limits(), facts: { roles: [], filesChanged: 0 },
        cost: { plan: 0, lead: 0, team: 0, other: 0, byModel: {} },
      };
      current = job;
      const onOuter = () => { job.abort.abort('interrupted'); job.pending?.resolve('stopped'); };
      if (signal?.aborted) onOuter(); else signal?.addEventListener('abort', onOuter, { once: true });
      const startedAt = now();
      // The limits are watched from outside the steps: the time limit and the monthly limit end the job.
      const timeTimer = timers.set(() => { job.abort.abort('time'); job.pending?.resolve('stopped'); }, job.lim.maxMinutes * 60_000);
      const spendWatch = timers.every(() => { if (spend?.blocked?.()) { job.abort.abort('spend'); job.pending?.resolve('stopped'); } }, 3000);
      let result;
      try {
        result = await work(job, site, String(request), emit, say);
      } catch (err) {
        if (err instanceof JobEnd) result = { outcome: err.outcome, reason: err.reason, line: err.line };
        else {
          // A stop can surface as an error from whatever was running; say why it really ended.
          try { checkStop(job, job.lim); } catch (end) { if (end instanceof JobEnd) result = { outcome: end.outcome, reason: end.reason, line: end.line }; }
          if (!result) {
            logs?.error('sites', `the website job failed (${failReason(err)})`);
            result = { outcome: 'failed', reason: 'error', line: SITE_LINES.failed };
          }
        }
      } finally {
        timers.clear(timeTimer);
        timers.stop(spendWatch);
        signal?.removeEventListener?.('abort', onOuter);
        if (job.pending) job.pending.resolve('stopped');
        try { await cleanUp(job); } catch (err) { logs?.error('sites', `tidying up the job failed (${failReason(err)})`); }
        current = null;
      }
      emit({ type: 'site', kind: 'clear' });
      const dollars = Math.round(job.dollars * 100) / 100;
      // The last line, with what it cost, is said by the chat tool (server/tools/sites.js), like a screen task's.
      const said = job.dollars > 0 ? `${result.line} ${costLine(job.dollars)}` : result.line;
      emit({ type: 'screen', kind: result.outcome === 'kept' || result.outcome === 'unchanged' ? 'done' : 'stopped', line: said });
      activity?.record({
        id: job.id, kind: 'site', proposedAt: startedAt, endedAt: now(), state: STATES[result.outcome] || 'failed',
        facts: { site: site.name, request: String(request).slice(0, 200) }, roles: job.facts.roles, dollars, cost: costSplit(job),
        ...(job.facts.models ? { models: job.facts.models } : {}),
        filesChanged: job.facts.filesChanged, reason: result.reason, line: result.line,
        ...(job.facts.answer ? { answer: job.facts.answer } : {}), ...(job.facts.how ? { how: job.facts.how } : {}),
      });
      // The log: counts, timings and the reason only (never the request or any code).
      logs?.event?.({ type: 'site-job', outcome: result.outcome, reason: result.reason, ms: now() - startedAt, dollars, files: job.facts.filesChanged, roles: job.facts.roles.length, refused: job.facts.refused || 0 });
      return { ...result, said, dollars, cost: costSplit(job), roles: job.facts.roles, filesChanged: job.facts.filesChanged };
    },

    /**
     * When Jarvis starts: remove work copies left by a job that never finished (Jarvis was closed
     * mid-job). Only business-data/site-jobs and the sites' own jarvis-job-* branches are touched.
     */
    async tidyUp() {
      if (current) return;
      let leftovers = [];
      try { leftovers = fs.readdirSync(jobsRoot); } catch { /* none yet */ }
      // Jobs' folders (j...) and checks' folders (c...).
      for (const name of leftovers) if (/^[jc][a-z0-9]+$/.test(name)) fs.rmSync(path.join(jobsRoot, name), removeOptions());
      for (const site of store.list()) {
        // Older versions of Jarvis made a Git worktree and branch per job: tidy those too.
        await siteGit(site, ['worktree', 'prune'], null);
        const r = await siteGit(site, ['branch', '--list', 'jarvis-job-*', '--format=%(refname:short)'], null);
        for (const b of r.stdout.split('\n').map((x) => x.trim()).filter((x) => /^jarvis-job-j[a-z0-9]+$/.test(x))) {
          await siteGit(site, ['branch', '-D', '-q', b], null);
        }
      }
    },

    /** The Stop button, Esc, or "stop". True if a job was running. */
    stop() {
      if (!current) return false;
      current.abort.abort('stop');
      current.pending?.resolve('stopped');
      return true;
    },

    /** The owner's answer to "Keep these changes. Okay?": words only, classified here. false if `id` isn't the question now. */
    decide(id, { answer, how = 'typed' } = {}) {
      const p = current?.pending;
      if (!p || p.id !== String(id) || typeof answer !== 'string') return false;
      const by = how === 'voice' ? 'voice' : 'typed';
      let verdict = classifyAnswer(answer);
      if (verdict === 'unclear') {
        p.unclear += 1;
        if (p.unclear < 2) { p.say?.(SITE_LINES.again); p.ask(SITE_LINES.again); return 'unclear'; }
        verdict = 'cancel';
      }
      p.resolve(verdict, by);
      return verdict;
    },
  };
}
