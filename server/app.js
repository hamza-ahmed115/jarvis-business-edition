// Jarvis's local web server: serves the window and a few small endpoints.
// Keys stay here; the browser only ever learns whether a key is present and working.

import { cutText } from './text.js';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { Readable } from 'node:stream';
import { execFile } from 'node:child_process';
import { PROJECT_DIR, readConfig, MODEL_CHOICES, readHelpUrl } from './config.js';
import { createBrain, classifyError, MAX_CALLS_PER_REPLY } from './brain.js';
import { createElevenLabs } from './voice-elevenlabs.js';
import { createSessions } from './conversation.js';
import { createLogs } from './logs.js';
import { ENV_TEMPLATE } from './env-template.js';
import { createListen, checkDeepgramKey, openDeepgram, FLUX_URL } from './listen.js';
import { createMemoryStore, REDACTED } from './memory.js';
import { READS_OUTSIDE } from './tools/own-word.js';
import { findTool, toolDefinitions } from './tools/index.js';
import { createFileStore, MAX_FILE_BYTES } from './files/store.js';
import { createFakeOpener } from './mac-open.js';
import { handleMemoryApi, yesOrNo } from './memory-api.js';
import { createGoogle, createGoogleWriter, GoogleError } from './google.js';
import { createApprovals, approvalAnswer, APPROVAL_MS, TIMED_OUT_LINE, KINDS } from './approvals.js';
import { createActivity, activityRow } from './activity.js';
import { notePeople, addressesIn } from './tools/people.js';
import { eventRef } from './tools/google.js';
import { createReminderStore, resolveWhen, reminderView, isOpen } from './reminders.js';
import { createAlerts, createSettingsStore, alertAnswer, inQuietHours } from './alerts.js';
import { createClock } from './test-clock.js';
import { createSpendMeter, PAUSED_REPLY, CAP_LINE } from './spend.js';
import { createBusinessStore } from './business/store.js';
import { createBusinessApi } from './business/api.js';
import { createLeads } from './business/leads.js';
import { createWebsiteCheck } from './business/website-check.js';
import { createQuotes } from './business/quotes.js';
import { deleteData } from './business/privacy.js';
import { proposeEmailTool } from './tools/actions.js';
import { FAKE_CHECKS, makeClaudeCreditCheck, makeElevenCheck } from './business/setup-check.js';
import { createScreenControl } from './screen/control.js';
import { createFakeScreenHands } from './screen/fake-hands.js';
import { createSiteJobs } from './sites/jobs.js';
import { createSiteCheck } from './sites/check.js';
import { createAgentJobs } from './agents/jobs.js';
import { isWindows, openInNotepad, windowsWording } from './windows.js';
import { windowsSpaceLine } from './sites/win-sandbox.js';
import { createTeam } from './agents/team.js';
import { createFollowups } from './autopilot/followups.js';
import { createLimits, bottleneckReport } from './autopilot/limits.js';
import { createAhead } from './autopilot/ahead.js';
import { createDecisions } from './autopilot/decisions.js';
import { createSecond } from './autopilot/second.js';
import { securityReport } from './business/security.js';
import { AGENT_DOLLARS } from './agents/limits.js';
import { createHudFeed, createDaySpend, hudView, createHeadlines } from './hud.js';

const PUBLIC_DIR = path.join(PROJECT_DIR, 'public');
const MAX_BODY = 64 * 1024;
const MAX_TEXT = 4000;
// Parts of a voice turn's wait that the browser reports for the timing log (AC-3).
// fluxEotMs: how long Deepgram Flux waited after their last word before ending their turn.
export const TIMING_PARTS = ['endpointMs', 'waitMs', 'claudeMs', 'chunkMs', 'voiceMs', 'fluxEotMs',
  // Natural listening lag (see build notes, "Lag fix"): how far behind the audio was.
  'fluxBacklogMs', 'fluxPageLagMs', 'fluxRelayLagMs', 'fluxDroppedMs'];
// Which listening heard the turn: Deepgram Flux or Chrome's built-in recognition.
export const EARS = ['flux', 'chrome'];
// Barge-in events the page may report: lowered for sound, stopped by their words, stopped by Space/Talk.
export const EVENT_TYPES = ['duck', 'stop-by-words', 'stop-by-key',
  // Natural listening's stream: paused in a quiet room, resumed (ms = until Deepgram was ready),
  // reconnected after a drop, or restarted because Deepgram had fallen behind (lag fix).
  'flux-doze', 'flux-wake', 'flux-reconnect', 'flux-refresh'];
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.json': 'application/json; charset=utf-8',
};

/** Settings = the shell environment plus projects/jarvis/.env (re-read on "Check again"). */
export function readSettings(envPath = path.join(PROJECT_DIR, '.env')) {
  let fromFile = {};
  try {
    // Trailing spaces are removed first: Node's reader would otherwise read "KEY= " followed by
    // a line break as if the next line were KEY's value (BUG-5).
    if (fs.existsSync(envPath)) fromFile = parseEnv(fs.readFileSync(envPath, 'utf8').replace(/[ \t]+$/gm, ''));
  } catch {
    // An unreadable .env is reported as "key missing" on the setup screen.
  }
  // Lines left empty in .env (the template has many) don't wipe a value set elsewhere.
  const filled = Object.fromEntries(Object.entries(fromFile).filter(([, v]) => String(v).trim() !== ''));
  return readConfig({ ...process.env, ...filled });
}

// cutText lives in text.js (the memory store uses it too); exported here as before.
export { cutText };

/**
 * Setup helper: open projects/jarvis/.env in TextEdit (Notepad on Windows) so the owner can paste their key.
 * If the file doesn't exist yet, it is first copied from .env.example (key names only,
 * no values). Jarvis never reads the key values here; it only opens the file for them.
 */
function openInTextEdit(file) {
  if (process.platform === 'darwin') execFile('open', ['-e', file], () => {});
  else if (isWindows()) openInNotepad(file);
}

export function openEnvInTextEdit(dir = PROJECT_DIR, opener = openInTextEdit) {
  const envPath = path.join(dir, '.env');
  if (!fs.existsSync(envPath)) {
    const example = path.join(dir, '.env.example');
    const template = fs.existsSync(example) ? fs.readFileSync(example, 'utf8') : ENV_TEMPLATE;
    fs.writeFileSync(envPath, template, { flag: 'wx', mode: 0o600 }); // readable only by the owner's account
  }
  opener(envPath);
  return true;
}

/** "(Local time: Sunday 15 November 2026, 16:04)", in the Mac's own time zone and clock style. */
export function timeNote(date = new Date()) {
  const day = date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return `(Local time: ${day}, ${time})`;
}

/**
 * Build the request handler. Everything outside (settings, Claude, voice, internet check)
 * can be swapped for stand-ins in tests.
 */
/** A "Forget this?" card stands for their very next message, or this long, whichever comes first. */
export const FORGET_CARD_MS = 2 * 60 * 1000;

export function createApp({
  loadSettings = readSettings,
  makeBrain = (cfg) => createBrain(cfg),
  makeVoice = (cfg) => createElevenLabs(cfg),
  logs = createLogs(),
  fetchImpl = globalThis.fetch,
  openEnv = openEnvInTextEdit,
  port = 8766,
  // Natural listening: the connection to Deepgram (or a stand-in), and its key check.
  openUpstream = openDeepgram,
  checkEarsKey = (key) => checkDeepgramKey(key, fetchImpl),
  fakeEars = false,
  fluxBase = FLUX_URL,
  // Memory (Step 2): saved facts and past conversations. server/index.js passes the real store
  // in business-data/; the default keeps everything in working memory, so tests never touch business-data/.
  memory = createMemoryStore(),
  // File memory: files the owner adds (server/files/store.js). index.js passes the real store in
  // business-data/files; the default keeps them in working memory, so tests never touch the data folder.
  files = createFileStore(),
  // Opening things on the Mac (server/mac-open.js). The default only records, so tests never open
  // anything; index.js passes the real opener (or, in test mode, the recording stand-in).
  opener = createFakeOpener(),
  // How long a "Forget this?" card waits for their yes or no (BUG-32). Any other message ends it sooner.
  forgetCardMs = FORGET_CARD_MS,
  // Reading Google Calendar and Gmail (Step 3a) through gws. Default: the gws set in settings
  // (GWS_PATH) or ~/.local/bin/gws; test mode and the tests pass a stand-in.
  google = null,
  // Changing the calendar and sending email (Steps 3b, 3c): the writer goes only to the approval
  // executor. With a stand-in reader (tests) and no writer given, every write is refused, so a
  // test can never reach the real Google by accident.
  googleWriter = null,
  // The Activity record (AC-35). server/index.js passes the one in business-data/; the default keeps it in
  // working memory, so tests never touch business-data/.
  activity = createActivity(),
  approvalMs = APPROVAL_MS,
  recheckMs,                       // tests only: shorter waits before searching Gmail again (BUG-59)
  // Step 4a: reminders, alerts and their settings. server/index.js passes the ones in business-data/; the
  // defaults keep everything in working memory, so tests never touch business-data/. `clock` is Jarvis's
  // "now": the Mac's clock, or in test mode one the Settings page can move.
  clock = createClock(),
  reminders = createReminderStore({ now: clock.now }),
  alertSettings = createSettingsStore(),
  alertsRoot = null,
  // Step 4b: the spending meter. server/index.js passes the one in business-data/spend/; the default keeps
  // its counts in working memory, so tests never touch business-data/.
  spend = createSpendMeter({ settings: alertSettings, now: clock.now, logs, safetyCap: MAX_CALLS_PER_REPLY }),
  // Business Edition: the owner's details and the About your business page. server/index.js passes
  // the one in business-data/; the default keeps everything in working memory.
  business = createBusinessStore(),
  // Where pasted keys are written. null (the default, and every test that doesn't set it) means
  // keys can't be saved, so a test can never change a real .env by accident.
  envPath = null,
  // "Check my setup": 'real' (server/index.js) makes the real checks; anything else uses stand-ins
  // that make no request at all.
  setupChecks = 'fake',
  // Later business features add their handlers here (name -> async (body) => [status, body]).
  businessFeatures = {},
  // Reading the business's own website (About page, Website check): GET and HEAD only.
  webFetch = globalThis.fetch,
  // Website check stand-ins (tests): the certificate and domain-renewal look-ups.
  certInfo = undefined, domainExpiry = undefined,
  // Reading sites built with JavaScript through Chrome in the background (index.js turns it on
  // for real use); null, the default, keeps it off in tests and test mode.
  webRender = null,
  // Where the business features keep their files (business-data/); null keeps them in working memory.
  businessRoot = null,
  // The Security tab: () => the network address the server really listens on (server/index.js); unknown in most tests.
  listenAddress = () => null,
  // Feature 9: () => the help link's web address ('' hides it). From business-edition.json.
  helpUrl = () => readHelpUrl(),
  // Screen control (server/screen/). The defaults are the stand-in hands, which only record, and no
  // Claude client, so a test can never touch the real screen or a paid API. index.js passes the real
  // ones (or, in test mode, the stand-ins).
  screenHands = createFakeScreenHands(),
  makeScreenClient = () => null,
  // Website jobs (server/sites/): { store, run, jobsRoot, chromePath, getQuery, chooseFolder, ... }. Default:
  // none, so a test can never copy a folder, run npm or start the Agent SDK. index.js passes the real ones
  // (or, in test mode, a pretend SDK and planner).
  sites = null,
  // Jarvis's own agents (server/agents/): { root, getQuery, getApiKey?, lookup? }. Default: none, so a test
  // can never start the Agent SDK. index.js passes the real ones (or, in test mode, a pretend SDK).
  agents = null,
  // The computer Jarvis runs on. On Windows website jobs need a one-time setup (docs/WINDOWS-TRIAL.md).
  platform = process.platform,
} = {}) {
  // Why website jobs, checks and adding a site can't be used right now, in plain words, or null when they can.
  const sitesOff = () => (isWindows(platform) ? windowsSpaceLine() : null);
  let services = null;
  function reload() {
    const config = loadSettings();
    services = { config, brain: meteredBrain(makeBrain(config)), voice: meteredVoice(makeVoice(config)), checked: null };
    return services;
  }
  /**
   * The monthly limit is enforced here, where the paid requests are made (AC-46): at 100% (and no
   * override) no Claude call starts, and each call's token counts go to the meter.
   */
  function meteredBrain(inner) {
    return {
      get ready() { return inner.ready; },
      warm: () => inner.warm?.(),                 // a free model look-up
      checkKey: () => inner.checkKey(),           // free too
      /** Business Edition's written jobs: the same limit and the same meter. */
      async complete(opts) {
        if (spend.blocked()) throw Object.assign(new Error('monthly limit reached'), { kind: 'paused' });
        if (!inner.complete) throw Object.assign(new Error('not available'), { kind: 'service' });
        return inner.complete({ ...opts, onUsage: (model, usage) => spend.addClaude(model, usage) });
      },
      // A fraction of a cent, at most about once an hour per model: counted and refused when paused.
      prime: (opts = {}) => (spend.blocked() || !inner.prime ? Promise.resolve(false)
        : inner.prime({ ...opts, onUsage: (model, usage) => spend.addClaude(model, usage) })),
      async reply(opts) {
        if (spend.blocked()) throw Object.assign(new Error('monthly limit reached'), { kind: 'paused' });
        return inner.reply({ ...opts, onUsage: (model, usage) => { spend.addClaude(model, usage); opts.onUsage?.(model, usage); } });
      },
    };
  }
  /** ElevenLabs: refused at 100% (the page then uses the Mac's voice); characters counted otherwise. */
  function meteredVoice(inner) {
    return {
      get enabled() { return inner.enabled; },
      warm: () => inner.warm?.(),
      checkKey: () => inner.checkKey(),
      async speak(text, signal) {
        if (spend.blocked()) return { ok: false, kind: 'paused' };
        const out = await inner.speak(text, signal);
        if (out.ok) spend.addVoiceChars(text.length);
        return out;
      },
    };
  }
  reload();
  const googleReader = google || createGoogle({ gwsPath: () => services.config.gwsPath, logs });
  const writer = googleWriter || (google
    ? { write: async () => { throw new GoogleError('google-missing', 'no writer in this setup'); } }
    : createGoogleWriter({ gwsPath: () => services.config.gwsPath, logs }));
  const sessions = createSessions();
  /** A line for Claude, sent with their next message (what happened on the card meanwhile). */
  function noteFor(sessionId, text) {
    const meta = sessions.get(sessionId).meta;
    (meta.actionNotes ||= []).push(text);
    if (meta.actionNotes.length > 10) meta.actionNotes.shift();
  }
  const followCards = new Map();     // approval card id -> the person it follows up (as readyToSend checked them)
  const approvals = createApprovals({
    writer, reader: googleReader, activity, logs, timeoutMs: approvalMs, ...(recheckMs ? { recheckMs } : {}),
    onNote: noteFor,
    // "Make it shorter" puts a new card up for the same follow-up: it needs the same last check.
    onPropose(a, old) {
      const p = old && followCards.get(old.id);
      if (p && a.kind === 'email' && a.plan.to.join() === p.address && [null, old.plan.replyTo].includes(a.plan.replyTo)) followCards.set(a.id, p);
    },
    // The card may have been up for minutes, or another window may have one for the same person: look again at the yes.
    before: async (a) => (followCards.has(a.id) ? followups.claim(followCards.get(a.id)) : null),
    onEnd(a) {
      if (a.kind !== 'email') return;
      const p = followCards.get(a.id);
      if (a.state === 'failed') { if (p) followups.release(p.address); return; }
      // Went, saved as a draft, or not sure: nobody is offered again. Also for an email to them that didn't start here.
      for (const address of a.plan.to) followups.sent(address, a.state === 'unknown' ? 'unknown' : a.mode);
      followCards.delete(a.id);
    },
    onDone(a, answer) {
      // A new event gets a ref, so "move it to 4" can find it.
      if (a.kind !== 'event-add') return;
      const ref = eventRef(sessions.get(a.sessionId).meta, a.plan.send.body.id);
      noteFor(a.sessionId, `The event "${a.facts.title}" is now on their calendar (${a.facts.when}); its ref is ${ref}.`);
    },
  });
  // One screen task at a time; its Claude calls go through the same spend meter as every reply.
  const screen = createScreenControl({
    makeClient: () => makeScreenClient(services?.config), hands: screenHands, settings: alertSettings, spend, activity, logs, port,
  });
  // One website job at a time; its Claude use goes through the same spend meter, and it shares Jarvis's
  // browser (for the preview) with screen tasks, so it won't start while a screen task runs.
  const siteStore = sites?.store || null;
  const siteJobs = sites ? createSiteJobs({
    ...sites,
    makeClient: sites.makeClient || (() => makeScreenClient(services?.config)),
    getApiKey: sites.getApiKey || (() => services?.config?.anthropicKey || null),
    hands: screenHands, settings: alertSettings, spend, activity, logs, isBrowserBusy: () => screen.running,
    otherBusy: () => !!siteCheck?.running, off: sitesOff,
  }) : null;
  // "Check my site": read only, Haiku page readers, its own $ limit; one website job or check at a time.
  const siteCheck = sites ? createSiteCheck({
    ...sites,
    makeClient: sites.makeClient || (() => makeScreenClient(services?.config)),
    settings: alertSettings, spend, activity, logs, isBrowserBusy: () => screen.running, otherBusy: () => !!siteJobs?.running, off: sitesOff,
  }) : null;
  // Agents Jarvis makes up for big jobs (send_agent): in the background, one at a time; their Claude use and
  // web searches go through the same spend meter. Their cards and spoken results come with the page's regular ask.
  const agentJobs = agents ? createAgentJobs({
    ...agents,
    getApiKey: agents.getApiKey || (() => services?.config?.anthropicKey || null),
    // The result check (Haiku, plain Messages API, no tools) uses an ordinary client, like the screen tasks'.
    makeClient: agents.makeClient || (() => makeScreenClient(services?.config)),
    files, settings: alertSettings, spend, activity, logs, now: clock.now, platform,
  }) : null;
  // The owner's saved agents, their reviews and fact checks (server/agents/team.js). Jobs run in agentJobs above.
  const teamHooks = {};       // filled in below by the limits the owner set
  const team = createTeam({ root: businessRoot, workRoot: agents?.root || null, jobs: agentJobs, brain: () => services.brain, business, activity, logs, now: clock.now, hooks: teamHooks });
  /** A line for Claude about a finished agent job, sent with the owner's next message (so "open that" works). */
  function agentNote(sessionId, text) {
    const meta = sessions.get(sessionId).meta;
    (meta.agentNotes ||= []).push(text);
    if (meta.agentNotes.length > 5) meta.agentNotes.shift();
  }
  /** The Security tab's report (server/business/security.js): tries the guards, reads no secrets. */
  const security = () => securityReport({
    envPath, agentRoot: agents?.root || null, agents: team.access(), address: listenAddress(), alone: limits.view().rules.filter((r) => r.on).map((r) => r.label),
    tools: toolDefinitions(platform).map((t) => ({ name: t.name, needsApproval: !!findTool(t.name)?.needsApproval })),
    spend: spend.view(), agentDollars: alertSettings.get().agentDollars || AGENT_DOLLARS,
    filesCount: files.list().length, sitesCount: siteStore?.list?.().length || 0,
    keys: { elevenlabs: !!services.config?.elevenKey, deepgram: !!services.config?.deepgramKey },
    recent: activity.list({ since: clock.now() - 30 * 86_400_000 }), platform,
  });
  let lastWarm = 0;
  let proposalNo = 0;
  // Reminders coming due, meeting heads-ups and the morning brief (server/alerts.js). The spoken
  // brief is Claude's, in one reply with no tools; if Claude can't be reached, code says it instead.
  const alerts = createAlerts({
    root: alertsRoot, reminders, settings: alertSettings, google: googleReader, now: clock.now, logs, spend,
    // Business Edition: the brief starts with customer enquiries waiting for a reply.
    getLeads: async () => (services.brain.ready ? leads.refresh() : leads.view()),
    speakBrief: async (request) => (await services.brain.reply({ messages: [{ role: 'user', content: request }], model: services.config.model })).text,
  });
  const nowNote = () => timeNote(new Date(clock.now()));
  // The HUD (server/hud.js): tool kinds used since the server started, and today's spend so far.
  const hudFeed = createHudFeed({ now: clock.now });
  const daySpend = createDaySpend({ root: alertsRoot, logs });
  // Calendar and email headlines for the HUD (plan C): the heads-ups' calendar read, plus important unread
  // at most every 10 minutes while the window asks. Working memory only.
  const headlines = createHeadlines({
    meetings: () => alerts.headlineMeetings, calendarState: () => alerts.calendarState, google: googleReader,
    showNames: () => alertSettings.get().hudHeadlines !== false, now: clock.now, logs,
  });

  /** Saving the transcript must never break the conversation; problems go to the log, without words. */
  function keep(fn) {
    try { return fn(); } catch (err) { logs.error('memory', err.kind === 'save' ? err.message : 'could not update memory'); return null; }
  }

  /**
   * "Forget this?" answered (by voice, typing or the card): delete for good, everywhere (AC-20).
   * `factIds` / `passageIds`: what is ticked on the card. Default: what the card pre-ticks (the
   * facts and the passages that mention the subject, never the "Also nearby?" ones).
   */
  function forget(proposal, factIds = proposal.factIds, passageIds = null) {
    const ids = factIds.filter((id) => proposal.factIds.includes(id));
    const listed = [...proposal.passages, ...(proposal.nearby || [])];
    const passages = passageIds ? listed.filter((p) => passageIds.includes(p.id)) : proposal.passages;
    const close = () => { for (const c of sessions.all()) if (c.meta.pendingForget?.id === proposal.id) c.meta.pendingForget = null; };
    // They unticked everything: nothing is deleted, not even here, and they hear "OK, I'll keep it."
    if (!ids.length && !passages.length) { close(); return { facts: 0, passages: 0, kept: true }; }
    const out = memory.applyForget({ factIds: ids, passages, phrases: proposal.phrases, currentId: proposal.currentId });
    // Open windows stop carrying it too: exactly the turns removed on disk, nothing more (BUG-46).
    const gone = new Map();
    for (const { conversationId, turn } of out.removedTurns) {
      if (!gone.has(conversationId)) gone.set(conversationId, new Set());
      gone.get(conversationId).add(turn);
    }
    second.forgetDetail();
    for (const c of sessions.all()) {
      const turns = c.meta.conversationId && gone.get(c.meta.conversationId);
      if (turns) c.redactSaved(turns, REDACTED);
    }
    close();
    return { facts: out.facts, passages: out.passages };
  }
  /** Is this window's "Forget this?" card still waiting for an answer? */
  const cardOpen = (meta) => !!meta.pendingForget && Date.now() - meta.pendingForget.at < forgetCardMs;
  /** The note about a damaged facts file goes to the log (without its content) and to the owner, once. */
  let noticeSent = false;
  function memoryNotice() {
    const n = memory.notice;
    if (!n || noticeSent) return null;
    noticeSent = true;
    logs.error('memory', `facts.json could not be read; ${n.error ? `it could not be moved aside (${n.error}), so memory will not be saved` : `moved aside as ${n.file}`}`);
    return { type: 'memory', kind: 'unreadable', file: n.file, blocked: !!n.blocked };
  }
  const memoryApi = { memory, sessions, forget, logs, cardOpen, notice: () => memory.notice, onDeleted: () => second.forgetDetail() };

  // ---- Internet link check (AC-52): any answer from Anthropic's address means we're online.
  let link = { online: true, at: 0 };
  async function isOnline() {
    if (Date.now() - link.at < 4000) return link.online;
    try {
      await fetchImpl('https://api.anthropic.com/', { method: 'HEAD', signal: AbortSignal.timeout(3000) });
      link = { online: true, at: Date.now() };
    } catch {
      link = { online: false, at: Date.now() };
    }
    return link.online;
  }

  // ---- Key checks (AC-50). Cached; "Check again" re-reads .env and checks afresh.
  async function status(recheck) {
    if (recheck) reload();
    const s = services;
    if (!s.checked) {
      const [claude, voice, ears] = await Promise.all([
        s.brain.checkKey(), s.voice.checkKey(), fakeEars ? 'ok' : s.config.deepgramKey ? checkEarsKey(s.config.deepgramKey) : 'missing',
      ]);
      s.checked = { claude, voice, ears };
    }
    // At the monthly limit the window opens with the free voice and Chrome's listening (AC-46);
    // `paidKeys` tells it whether that will change once paid requests are allowed again.
    const paused = spend.blocked();
    const fluxKey = fakeEars || !!s.config.deepgramKey;
    return {
      claude: s.checked.claude,
      model: s.config.model,
      voice: {
        premium: s.voice.enabled && !paused, status: s.checked.voice, provider: s.voice.enabled && !paused ? 'elevenlabs' : 'browser',
        // Voice in: natural listening (Deepgram Flux) when its key is there, Chrome's otherwise.
        ears: { flux: fluxKey && !paused, status: s.checked.ears },
        paidKeys: s.voice.enabled || fluxKey,
      },
      spend: spend.view(),
      keyNames: { claude: 'ANTHROPIC_API_KEY', voice: 'ELEVENLABS_API_KEY' },
      // Business Edition: the setup screen asks for these first.
      owner: business.owner(),
      canSaveKeys: !!envPath,
    };
  }

  const allowedOrigins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
  const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);

  const listen = createListen({
    getServices: () => services,
    logs,
    allowedOrigins,
    allowedHosts,
    openUpstream,
    checkKey: fakeEars ? async () => 'ok' : checkEarsKey,
    fluxBase,
    enabled: () => fakeEars || !!services.config.deepgramKey,
    // Step 4b: no new streams at the monthly limit (the page uses Chrome's listening), and the
    // seconds of audio streamed are counted.
    paused: () => spend.blocked(),
    onAudioSeconds: (sec) => spend.addListenSeconds(sec),
  });

  // ---- Business Edition endpoints (/api/business/...)
  const googleStatus = async () => {
    try {
      await googleReader.call('calendar events list', { calendarId: 'primary', maxResults: 1, timeMin: new Date().toISOString(), fields: 'items(id)' });
      return 'ok';
    } catch (err) {
      return ['google-login', 'google-permission', 'google-missing'].includes(err.kind) ? err.kind : 'unreachable';
    }
  };
  const realChecks = () => ({
    claude: makeClaudeCreditCheck(),
    claudeModel: () => services.brain.checkKey(),
    voice: makeElevenCheck(fetchImpl),
    voiceModel: () => services.voice.checkKey(),
    ears: (key) => checkEarsKey(key),
    google: googleStatus,
  });
  // ---- Feature 5: the lead spotter. It reads with the read-only runner; a reply is only ever
  // proposed, as the usual email approval card, and sent only after the owner's yes on it.
  const leads = createLeads({ root: businessRoot, google: googleReader, brain: () => services.brain, business, now: clock.now, logs });
  // ---- Autopilot (server/autopilot/): follow-ups with checks, what waits for the owner, limits, jobs at set times, how the
  // owner decides, and the second Jarvis. None of these is given the Google writer or the approvals.
  const auto = { root: businessRoot, brain: () => services.brain, logs, now: clock.now };
  const followups = createFollowups({ ...auto, google: googleReader, business });
  const limits = createLimits({ ...auto, team, leads, spend, activity });
  const ahead = createAhead({ ...auto, team, memory, activity });
  const decisions = createDecisions({ ...auto, activity });
  const second = createSecond({ ...auto, memory, business });
  Object.assign(teamHooks, { onRun: limits.onRun, onSuggestions: limits.onSuggestions });
  const autopilot = {
    followups, limits, ahead, decisions, second,
    report: () => bottleneckReport({
      entries: activity.list({ since: clock.now() - 30 * 86_400_000 }), suggestions: team.view().suggestions,
      leads: leads.view().items.filter((l) => !l.answered), followups: followups.view().ready.length, now: clock.now(),
    }),
    view: () => ({
      report: autopilot.report(), limits: limits.view(), ahead: ahead.view(), decisions: decisions.view(), second: second.view(),
      agents: team.access().map((a) => ({ id: a.id, name: a.name, paused: a.paused })), busy: !!agentJobs?.running,
    }),
    /** About once a minute while Jarvis runs (server/index.js). */
    async tick() { ahead.tick(); await limits.tick(); },
  };
  const autoDone = (out) => [out.ok ? 200 : 409, { ...out, ...autopilot.view() }];
  const followDone = (out) => [out.ok ? 200 : 409, { ...out, ...followups.view() }];
  const autoHandlers = {
    'auto/get': async () => [200, { ok: true, ...autopilot.view() }],
    'auto/rule': async (body) => autoDone(limits.set({ rule: body.rule, on: body.on })),
    'auto/per-day': async (body) => autoDone(limits.set({ perDay: body.perDay ?? null })),
    'auto/look': async () => autoDone(await ahead.look()),
    'auto/job-save': async (body) => autoDone(ahead.save(body.job && typeof body.job === 'object' ? body.job : {})),
    'auto/job-yes': async (body) => autoDone(ahead.approve(body.id)),
    'auto/job-no': async (body) => autoDone(ahead.decline(body.id)),
    'auto/job-on': async (body) => autoDone(ahead.toggle(body.id, body.on === true)),
    'auto/job-remove': async (body) => autoDone(ahead.remove(body.id)),
    'auto/learn': async () => autoDone(await decisions.learn()),
    'auto/habit-yes': async (body) => autoDone(decisions.approve(body.id)),
    'auto/habit-no': async (body) => autoDone(decisions.decline(body.id)),
    'auto/habit-add': async (body) => autoDone(decisions.add(body.text)),
    'auto/habit-remove': async (body) => autoDone(decisions.remove(body.id)),
    'auto/second': async () => autoDone(await second.compare()),
    'auto/second-use': async (body) => autoDone(second.use(body.at)),
    'auto/second-undo': async () => autoDone(second.undo()),
    'follow/list': async () => [200, { ok: true, ...followups.view() }],
    'follow/check': async () => followDone(await followups.check()),
    'follow/draft': async (body) => followDone(await followups.draft(body.id)),
    'follow/save': async (body) => followDone(followups.save(body.id, body.text)),
    'follow/never': async (body) => followDone(followups.never(body.id)),
    'follow/allow': async (body) => followDone(followups.allow(body.address)),
    'follow/send': async (body) => {
      const sessionId = String(body.sessionId || '');
      if (!sessionId) return [400, { ok: false, kind: 'bad' }];
      const card = await followCard(sessionId, body.id, body.text, (draft) => approvals.propose(sessionId, draft));
      return card.ok ? [200, { ok: true, actions: card.actions }] : followDone(card);
    },
  };
  /**
   * A follow-up's card, from the Leads tab or asked for by voice: checks everything again, then puts the usual approval
   * card up. Nothing is sent here. `out` is the email tool's own answer, for Jarvis's brain.
   */
  async function followCard(sessionId, id, text, propose) {
    const ready = await followups.readyToSend(id, text);
    if (!ready.ok) return ready;
    const meta = sessions.get(sessionId).meta;
    notePeople(meta, [{ address: ready.address, name: ready.name }]);
    try {
      const out = await proposeEmailTool.run(ready.input, {
        google: googleReader, session: meta, now: clock.now,
        propose: (draft) => {
          // The person who was checked, and nobody else.
          if (draft.plan.to.join() !== ready.address) throw new Error('the follow-up card was for someone else');
          const made = propose(draft);
          if (made.action) followCards.set(made.action.id, ready.person);
          return made;
        },
      });
      const actions = (out.events || []).filter((e) => e.type === 'action').map((e) => e.action);
      return actions.length ? { ok: true, actions, out } : { ok: false, kind: 'card' };
    } catch (err) { return leadProblem(err); }
  }
  const leadProblem = (err) => ({ ok: false, kind: err.kind === 'paused' ? 'paused' : err.kind === 'key' ? 'key' : String(err.kind || '').startsWith('google') ? err.kind : 'claude' });
  // ---- Feature 6: the website check. Looks only (GET/HEAD, certificate, public registry).
  const website = createWebsiteCheck({ root: businessRoot, business, fetchImpl: webFetch, certInfo, expiry: domainExpiry, render: webRender, now: clock.now, logs });
  const websiteHandlers = {
    'website/get': async () => [200, { ok: true, report: website.last(), site: business.site() }],
    'website/check': async (body) => {
      if (typeof body.site === 'string' && body.site.trim()) business.setSite(body.site);
      const out = await website.check({ auto: body.auto === true });
      return [200, out];
    },
  };
  // ---- Feature 7: quotes. Saving to Google Drive is only ever an approval card.
  const quotes = createQuotes({ root: businessRoot, business, brain: () => services.brain, now: clock.now, logs });
  const quoteHandlers = {
    'quotes/list': async () => [200, { ok: true, items: quotes.list(), template: quotes.template() }],
    'quotes/get': async (body) => { const q = quotes.get(body.id); return q ? [200, { ok: true, quote: q }] : [409, { ok: false, kind: 'gone' }]; },
    'quotes/template': async (body) => { const out = quotes.setTemplate(body.template); return [out.ok ? 200 : 500, out]; },
    'quotes/draft': async (body) => {
      if (!services.brain.ready) return [409, { ok: false, kind: 'key' }];
      try {
        const out = await quotes.draft({ customer: body.customer, email: body.email, job: body.job });
        return [out.ok ? 200 : 400, out];
      } catch (err) {
        logs.error('quotes', `draft failed (${err.kind || 'error'})`);
        return [502, { ok: false, kind: err.kind === 'paused' ? 'paused' : 'claude' }];
      }
    },
    'quotes/save': async (body) => { const out = quotes.update(String(body.id || ''), body.quote || {}); return [out.ok ? 200 : 409, out]; },
    'quotes/drive-text': async (body) => { const q = quotes.get(body.id); return q ? [200, { ok: true, text: quotes.text(q.id) }] : [409, { ok: false, kind: 'gone' }]; },
    'quotes/remove': async (body) => { const out = quotes.remove(String(body.id || '')); return [out.ok ? 200 : 409, out]; },
    'quotes/drive': async (body) => {
      // Only a card: the Drive file is made by the approval executor after the owner's yes.
      const sessionId = String(body.sessionId || '');
      if (!sessionId) return [400, { ok: false, kind: 'bad' }];
      const out = quotes.driveDraft(String(body.id || ''));
      if (!out.ok) return [409, out];
      const made = approvals.propose(sessionId, out.draft);
      if (made.busy) return [409, { ok: false, kind: 'busy' }];
      return [200, { ok: true, actions: made.views }];
    },
  };
  // ---- Feature 8: Delete everything. Only the business data folder, only after the owner's
  // "are you sure" (the exact words below come from that card). Keys, settings and the spend total stay.
  const privacyHandlers = {
    'privacy/delete-all': async (body) => {
      if (body.confirm !== 'delete everything') return [400, { ok: false, kind: 'confirm' }];
      if (!businessRoot) return [409, { ok: false, kind: 'no-folder' }];
      memory.deleteAll();
      const out = deleteData(businessRoot);
      for (const s of [business, leads, website, quotes, reminders, alerts, files, siteStore, team, agentJobs, followups, limits, ahead, decisions, second]) s?.reset?.();
      followCards.clear();
      sessions.clear();
      logs.event?.({ type: 'privacy', state: 'deleted-everything', files: out.deleted, failed: out.failed });
      return [out.failed ? 500 : 200, { ok: !out.failed, kind: out.failed ? 'partly' : undefined }];
    },
  };
  const leadHandlers = {
    'leads/list': async () => [200, { ok: true, ...leads.view() }],
    'leads/refresh': async (body) => {
      if (!services.brain.ready) return [409, { ok: false, kind: 'key', ...leads.view() }];
      const out = await leads.refresh({ force: body.force === true });
      return [200, out];
    },
    'leads/draft': async (body) => {
      try {
        const out = await leads.draft(String(body.id || ''));
        return [out.ok ? 200 : 409, out];
      } catch (err) {
        logs.error('leads', `draft failed (${err.kind || 'error'})`);
        return [502, leadProblem(err)];
      }
    },
    'leads/save': async (body) => { const out = leads.saveDraft(String(body.id || ''), body.text); return [out.ok ? 200 : 409, out]; },
    'leads/dismiss': async (body) => { const out = leads.dismiss(String(body.id || '')); return [out.ok ? 200 : 409, out]; },
    'leads/send': async (body) => {
      // Puts the approval card up in this window, exactly like "reply to ..." by voice. Nothing is sent here.
      const target = leads.replyTarget(String(body.id || ''));
      if (!target) return [409, { ok: false, kind: 'gone' }];
      if (!target.address) return [409, { ok: false, kind: 'no-address' }];
      const sessionId = String(body.sessionId || '');
      if (!sessionId) return [400, { ok: false, kind: 'bad' }];
      const meta = sessions.get(sessionId).meta;
      if (target.viaForm) notePeople(meta, [{ address: target.address, name: target.name }]);
      const input = target.viaForm
        ? { reply_to_email_id: null, to: [target.address], subject: /^re:/i.test(target.subject) ? target.subject : `Re: ${target.subject}`, text: String(body.text || '') }
        : { reply_to_email_id: target.emailId, to: [], subject: null, text: String(body.text || '') };
      try {
        const out = await proposeEmailTool.run(input, {
          google: googleReader, session: meta, now: clock.now,
          propose: (draft) => approvals.propose(sessionId, draft),
        });
        const views = (out.events || []).filter((e) => e.type === 'action').map((e) => e.action);
        if (!views.length) return [409, { ok: false, kind: 'card', problem: String(out.result || '').slice(0, 300) }];
        return [200, { ok: true, actions: views }];
      } catch (err) {
        return [502, leadProblem(err)];
      }
    },
  };
  // ---- Your agents: the only way a saved agent is changed (this window's own page; the Origin is checked above).
  const teamDone = (out) => [out.ok ? 200 : 409, { ...out, ...team.view() }];
  const teamNote = (body) => (body.sessionId ? (text) => agentNote(String(body.sessionId), text) : null);
  const teamHandlers = {
    'team/get': async () => [200, { ok: true, ...team.view() }],
    'team/save': async (body) => teamDone(team.save(body.agent && typeof body.agent === 'object' ? body.agent : {})),
    'team/starters': async () => teamDone(team.addStarters()),
    'team/remove': async (body) => teamDone(team.remove(body.id)),
    'team/pause': async (body) => teamDone(team.pause(body.id)),
    'team/resume': async (body) => teamDone(team.resume(body.id)),
    'team/undo': async (body) => teamDone(team.undo(body.id)),
    'team/approve': async (body) => teamDone(team.approve(body.id)),
    'team/decline': async (body) => teamDone(team.decline(body.id)),
    'team/run': async (body) => teamDone(team.run(body.id, body.brief, { onNote: teamNote(body) })),
    'team/check': async (body) => teamDone(team.checkFacts({ result: body.result }, { onNote: teamNote(body) })),
    'team/review': async () => teamDone(await team.review()),
    'team/open': async (body) => {
      const file = team.resultFile(body.result);
      const opened = file ? await opener.path(file) : { ok: false };
      return [opened.ok ? 200 : 409, { ok: !!opened.ok, kind: opened.ok ? undefined : 'gone' }];
    },
    'security/get': async () => [200, { ok: true, ...(await security()) }],
  };
  const businessApi = createBusinessApi({
    business, envPath, logs, reload: () => reload(), brain: () => services.brain, webFetch, webRender, helpUrl,
    config: () => services.config,
    checks: () => (setupChecks === 'real' ? realChecks() : (setupChecks && typeof setupChecks === 'object' ? setupChecks : FAKE_CHECKS)),
    features: { ...leadHandlers, ...websiteHandlers, ...quoteHandlers, ...privacyHandlers, ...teamHandlers, ...autoHandlers, ...businessFeatures },
  });

  function send(res, code, obj) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  }

  // Documents for the About page (PDFs) need more room than ordinary requests.
  const BIG_BODY = { '/api/business/about/draft': 24 * 1024 * 1024 };
  function readJson(req, max = MAX_BODY) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > max) { reject(Object.assign(new Error('too big'), { code: 413 })); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
        catch { reject(Object.assign(new Error('bad json'), { code: 400 })); }
      });
      req.on('error', reject);
    });
  }

  function readBytes(req, max) {
    return new Promise((resolve, reject) => {
      let size = 0; const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        // Too big: stop keeping it, but let the rest arrive, so the page gets a clear answer
        // rather than a broken connection.
        if (size > max) { if (chunks.length) { chunks.length = 0; reject(Object.assign(new Error('too big'), { kind: 'too-big' })); } return; }
        chunks.push(c);
      });
      req.on('end', () => { if (size <= max) resolve(Buffer.concat(chunks)); });
      req.on('error', reject);
    });
  }

  async function addFile(req, res) {
    const origin = req.headers.origin;
    if (!origin || !allowedOrigins.has(origin) || !/^application\/octet-stream\b/i.test(req.headers['content-type'] || '')) { send(res, 403, { error: 'forbidden' }); return; }
    if (Number(req.headers['content-length']) > MAX_FILE_BYTES) {
      // Let it arrive and throw it away, then answer: the page reads a clear answer, not a broken connection.
      req.resume();
      req.on('end', () => send(res, 413, { ok: false, kind: 'too-big' }));
      return;
    }
    let name = '';
    try { name = decodeURIComponent(String(req.headers['x-file-name'] || '')); } catch { /* left empty: refused below */ }
    try {
      const bytes = await readBytes(req, MAX_FILE_BYTES);
      const out = await files.add(name, bytes);
      send(res, 200, { ok: true, ...out });
    } catch (err) {
      const kind = ['too-big', 'too-many', 'unsupported', 'damaged', 'locked', 'scanned', 'empty', 'save'].includes(err.kind) ? err.kind : 'damaged';
      // Never the file's name or contents in the log: only what kind of problem it was.
      if (kind === 'damaged') logs.error('files', `a file could not be read (${String(err.message || '').slice(0, 80)})`);
      if (!res.headersSent) send(res, kind === 'too-big' ? 413 : 200, { ok: false, kind, ...(err.advice ? { advice: err.advice } : {}) });
    }
  }

  function serveStatic(req, res, urlPath) {
    const rel = urlPath === '/' ? 'index.html' : decodeURIComponent(urlPath).replace(/^\/+/, '');
    const file = path.resolve(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) { send(res, 404, { error: 'not found' }); return; }
    fs.readFile(file, (err, data) => {
      if (err) { send(res, 404, { error: 'not found' }); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }

  // ---- POST /api/chat: stream one reply as newline-delimited JSON events.
  async function chat(req, res, body) {
    const text = cutText(String(body.text || '').trim(), MAX_TEXT);
    if (!text) { send(res, 400, { error: 'empty' }); return; }
    const { brain } = services;
    if (!brain.ready) {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ type: 'error', kind: 'key' }) + '\n');
      return;
    }

    const convo = sessions.get(body.sessionId);
    const meta = convo.meta;
    // A plain yes or no as their very next message after "Forget this?": answered here, with no
    // Claude call (AC-20). Anything else, or a late answer, ends the card: a later "yes" to some
    // other question must never delete memory (BUG-32).
    const card = meta.pendingForget;
    const answer = card && cardOpen(meta) ? yesOrNo(text) : null;
    if (answer) { answerForgetLocally(res, convo, text, answer, body.forgetTicks); return; }
    meta.pendingForget = null;

    // Addresses they type themselves may be used (an address is never invented).
    notePeople(meta, addressesIn(text));
    // An approval card is up: their words are judged here, in code, never by Claude (AC-32).
    const before = [];      // card changes to show before Claude's reply
    const action = approvals.waitingFor(body.sessionId);
    if (action) {
      if (await answerCard(res, convo, body.sessionId, text, action, before, body.maybeEcho === true)) return;
    } else if (approvalAnswer(text, null) === 'yes' && approvals.takeTimedOut(body.sessionId)) {
      // "yes" just after a card timed out: say so, and let Claude set it up again if they want.
      await answerLocally(res, convo, text, async () => TIMED_OUT_LINE);
      return;
    } else {
      approvals.forgetTimedOut(body.sessionId);
    }
    // An alert on top of the screen ("done", "snooze", "yes" to the brief): judged here, in code.
    const alertKind = !action && body.alertKey ? alerts.showingKind(body.alertKey) : null;
    const alertSaid = alertKind ? alertAnswer(text, alertKind) : null;
    if (alertSaid) { await answerAlert(res, convo, text, String(body.alertKey), alertSaid); return; }
    // Monthly limit reached (AC-46): answered here, with no Claude call, and the page shows why.
    if (spend.blocked()) {
      await answerLocally(res, convo, text, async (emit) => { emit({ type: 'spend', view: spend.view() }); return PAUSED_REPLY; });
      return;
    }

    if (!meta.conversationId) meta.conversationId = memory.newConversationId();
    const saved = keep(() => memory.addTurn(meta.conversationId, { role: 'user', text }));   // saved on the Mac (AC-17)
    // What happened on a card since their last message (a click, a timeout) travels with this one.
    const notes = (meta.actionNotes || []).splice(0).map((n) => `(Note for Jarvis, from the approval card: ${n})`);
    const agentNotes = (meta.agentNotes || []).splice(0);
    for (const n of agentNotes) notes.push(`(Note for Jarvis, from an agent job: ${n})`);
    // Jarvis has just asked about tomorrow's meetings: this message may be the answer, so Claude is told it was asked.
    const tomorrow = alerts.tomorrowNote(body.sessionId, text);
    if (tomorrow) notes.push(`(Note for Jarvis: ${tomorrow})`);
    // Which earlier agent results exist (ids, roles, titles, times), so "make that into a Word document" can hand
    // the right one on. Sent again only when the list has changed in this conversation.
    let recent = null;
    try { recent = agentJobs?.recentNote() || null; } catch { logs.error('agents', 'listing recent agent results failed'); }
    if (recent && recent !== meta.recentAgents) { notes.push(`(Note for Jarvis: ${recent})`); meta.recentAgents = recent; }
    const replyId = convo.begin(text, [nowNote(), ...notes].join('\n'), saved);
    // Has this reply read other people's text? Then it can't change agents or set-time jobs (server/tools/own-word.js).
    const turn = { id: replyId, said: text, outside: agentNotes.length > 0 };
    const messages = convo.toMessages();
    const abort = new AbortController();
    // Cards made during this reply. If the reply is stopped, the page may never have shown them,
    // so they are cancelled: only a card they have seen can be approved (BUG-58).
    const madeHere = [];
    const dropUnseen = () => {
      for (const id of madeHere) void approvals.decide(body.sessionId, id, 'cancel', { by: 'system', reason: 'interrupted' });
    };
    // The owner interrupted (the browser cancels its request): stop Claude too, so we don't pay for unspoken words.
    res.on('close', () => { if (!res.writableFinished) { abort.abort(); dropUnseen(); } });

    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const emit = (obj) => { if (!res.destroyed) res.write(JSON.stringify(obj) + '\n'); };
    emit({ type: 'start', replyId });
    if (card) emit({ type: 'memory', kind: 'expired', proposalId: card.id });   // the page closes the card
    for (const ev of before) emit(ev);
    const notice = memoryNotice();
    if (notice) emit(notice);

    let written = '';
    // A short line Jarvis says itself in the middle of a reply (a screen task's progress): spoken and
    // kept in the record like the rest of the reply.
    const speak = (line) => {
      const piece = `${written && !/\s$/.test(written) ? ' ' : ''}${line} `;
      written += piece;
      emit({ type: 'text', text: piece });
    };
    try {
      // AC-55: the model picked in the window, but only from the allow-list (never a free string).
      const model = MODEL_CHOICES.includes(body.model) ? body.model : services.config.model;
      // Tools run here on the Mac; what they changed or found is shown on the page (pill, card,
      // source, email list). A Google look-up first tells the page what it is checking, and
      // whether anything has been said yet this turn (if not, the page says "Let me check.", AC-4).
      // How much file text this reply has read so far (limits in server/tools/files.js).
      const fileBudget = { used: 0 };
      let calls = 0;
      const runTool = async (name, input) => {
        // Stopped: the rest of this reply's tool calls don't run (BUG-58).
        if (abort.signal.aborted) return { result: 'Stopped: the owner interrupted.', isError: true };
        const tool = findTool(name);
        if (!tool) return { result: `There is no tool called ${name}.`, needsReply: true, isError: true };
        if (tool.lookup) emit({ type: 'lookup', what: tool.lookup, quiet: !written.trim() });
        // Tools get the Google reader, a way to put up a card, and the Activity record to read:
        // never the writer, and never a way to approve.
        const propose = (draft) => {
          const made = approvals.propose(body.sessionId, draft);
          if (made.action) madeHere.push(made.action.id);
          return made;
        };
        // Marked before it runs: a look-up that fails half-way may have shown something too.
        if (READS_OUTSIDE.has(name)) turn.outside = true;
        const out = await tool.run(input, {
          store: memory, session: meta, newId: () => `p${++proposalNo}`, google: googleReader,
          reminders, now: clock.now,
          propose, turn,
          activity: { list: (o) => activity.list(o) },
          business: { leads, website },
          files, fileBudget, opener,
          // Screen tasks: page events, spoken progress, and this reply's stop (the owner interrupted).
          screen, emit, say: speak, signal: abort.signal,
          // Website jobs: the same page events, spoken lines and stop.
          siteJobs, siteStore, siteCheck,
          // Agents: started here, run in the background; the result comes back as a note with their next message.
          agentJobs, team, security, autopilot, noteAgent: (text) => agentNote(body.sessionId, text),
          followUpCard: (id, words) => followCard(body.sessionId, id, words, propose),
          // Jarvis's own window: alert settings and quotes (server/tools/app.js).
          settings: alertSettings, quotes,
        });
        if (out.outside) turn.outside = true;
        if (abort.signal.aborted) { dropUnseen(); return { result: 'Stopped: the owner interrupted.', isError: true }; }
        if (!out.isError) hudFeed.noteTool(name);         // the HUD's Activity panel: the kind of action only
        for (const ev of out.events || []) emit(ev);
        return out;
      };
      const result = await brain.reply({
        model,
        messages,
        signal: abort.signal,
        onText: (delta) => { written += delta; emit({ type: 'text', text: delta }); },
        // Changes apply from the very next reply (AC-19). The About your business notes come first; the
        // added files' names follow the facts (names only: their contents are read with the file tools).
        facts: [business.contextForPrompt(), team.forPrompt(), decisions.forPrompt(), second.forPrompt(), memory.factsForPrompt(), files.forPrompt()].filter(Boolean).join('\n\n'),
        runTool,
        // The card's "Steps n/4": each finished Claude call of this reply (a number only).
        onUsage: () => emit({ type: 'step', n: ++calls }),
      });
      // Everything said in this reply, including any lines Jarvis said itself during a screen task.
      let said = written.trim() ? written : result.text;
      if (result.stopReason === 'tool_limit') {
        // Safety cap (AC-47): Jarvis says plainly that it stopped; nothing carries on by itself.
        const piece = said && !/\s$/.test(said) ? ` ${CAP_LINE}` : CAP_LINE;
        said += piece;
        emit({ type: 'text', text: piece });
        logs.event?.({ type: 'safety-cap', calls: result.calls ?? null });
      }
      convo.written(replyId, said);
      emit({ type: 'done', stopReason: result.stopReason, model: result.model });
      // Per reply: how fast Claude started, and whether the prompt cache was used (AC-3).
      const u = result.usage || {};
      logs.claude?.({
        model: result.model, firstTextMs: result.firstTextMs ?? null,
        inputTokens: u.input_tokens ?? null, cacheReadTokens: u.cache_read_input_tokens ?? null,
        cacheWriteTokens: u.cache_creation_input_tokens ?? null, outputTokens: u.output_tokens ?? null,
      });
    } catch (err) {
      const kind = err.kind || classifyError(err);
      if (written) convo.written(replyId, written);
      else { convo.abandon(replyId); keep(() => memory.dropLastUserTurn(meta.conversationId)); }
      if (kind === 'paused') emit({ type: 'spend', view: spend.view() });   // the limit was reached just now
      if (kind !== 'aborted') {
        if (kind !== 'paused') logs.error('chat', err);
        emit({ type: 'error', kind });
      }
    }
    res.end();
  }

  /**
   * Their words while an approval card waits (AC-32), judged in code:
   *   clear yes        -> it runs, once, and Jarvis says the result (from code)
   *   "save as draft"  -> saved as a draft (email)
   *   clear no         -> Cancelled
   *   "hmm, maybe"     -> asked once: "Send it, or not?"; anything but a clear yes after that -> Cancelled
   *   anything else    -> goes to Claude; the card stays up (Claude may propose a changed card)
   * A bare "yes" after other talk might answer something else, so it is first asked about.
   * `maybeEcho`: the page heard one word that is how Jarvis's own words just ended (BUG-57).
   * Returns true when answered here. `before`: card changes to show if Claude answers instead.
   */
  async function answerCard(res, convo, sessionId, text, action, before, maybeEcho = false) {
    const k = KINDS[action.kind];
    // A spoken one-word yes that is also the last word Jarvis just said may be its own voice
    // coming back (the page flags it): it is asked about, never taken as a yes (BUG-57).
    const heard = approvalAnswer(text, action.kind);
    const said = maybeEcho && (heard === 'yes' || heard === 'draft') ? 'unclear' : heard;
    const go = said === 'yes' || said === 'draft';
    if (go && (action.fresh || action.asked)) {
      await answerLocally(res, convo, text, async (emit) => {
        emit({ type: 'lookup', what: action.kind === 'email' ? 'send' : 'calendar-change', quiet: false });
        const running = approvals.decide(sessionId, action.id, said === 'draft' ? 'draft' : 'approve', { by: 'said', words: cutText(text, 200) });
        emit({ type: 'action', action: approvals.view(action) });   // "Sending…": locked at once
        const out = await running;
        if (out.stale) return out.view?.state === 'cancelled' ? TIMED_OUT_LINE : 'That card has already been answered.';
        emit({ type: 'action', action: out.view });
        if (action.failure === 'google-login') emit({ type: 'google', kind: 'login' });
        if (action.failure === 'google-permission') emit({ type: 'google', kind: 'permission' });
        return out.say;
      });
      return true;
    }
    if (go) {
      // Other things were said since the card came up: make sure this yes is meant for it.
      approvals.asked(action);
      await answerLocally(res, convo, text, async () => `Do you mean ${approvals.aboutText(action)}? ${k.ask}`);
      return true;
    }
    if (action.asked || ((said === 'no' || said === 'unclear') && action.fresh)) {
      if (said === 'unclear' && !action.asked) {
        approvals.asked(action);
        await answerLocally(res, convo, text, async () => k.ask);
        return true;
      }
      const reason = said === 'no' ? 'no' : said === 'unclear' ? 'unclear' : 'moved-on';
      const out = await approvals.decide(sessionId, action.id, 'cancel', { by: 'said', words: cutText(text, 200), reason });
      if (said === 'no' || said === 'unclear') {
        await answerLocally(res, convo, text, async (emit) => { emit({ type: 'action', action: out.view }); return out.say; });
        return true;
      }
      // After "Send it, or not?" they moved on to something else: Cancelled, and Claude answers them.
      before.push({ type: 'action', action: out.view });
      noteFor(sessionId, `The owner didn't give a clear yes, so the approval card for ${approvals.aboutText(action)} was cancelled and ${k.nothing}.`);
      return false;
    }
    approvals.stale(sessionId);
    return false;
  }

  /**
   * Their spoken answer to the alert on top (AC-43): dismiss or snooze it, or open the morning brief
   * ("yes" plays it: the brief is then this reply, so it is in the record like anything Jarvis says).
   */
  async function answerAlert(res, convo, text, key, said) {
    await answerLocally(res, convo, text, async (emit) => {
      if (said === 'play' || said === 'show') {
        const out = await alerts.openBrief(said);
        if (!out.ok) return 'That brief has already gone.';
        emit({ type: 'alert', kind: 'brief', view: out.view });
        return said === 'play' ? out.say : 'Here it is.';
      }
      const out = alerts.act(key, said);
      emit({ type: 'alert', kind: 'acted', result: out });
      if (!out.ok) return 'That one has already gone.';
      if (said === 'snooze') return out.say;
      return key.startsWith('tomorrow|') ? 'OK. I’ll still give you a heads-up before each one.' : 'OK, dismissed.';
    });
  }

  /**
   * A reply written here, not by Claude, recorded like any reply. `work(emit)` may show card
   * changes, and returns what Jarvis says.
   */
  async function answerLocally(res, convo, text, work) {
    const meta = convo.meta;
    if (!meta.conversationId) meta.conversationId = memory.newConversationId();
    const saved = keep(() => memory.addTurn(meta.conversationId, { role: 'user', text }));
    const replyId = convo.begin(text, nowNote(), saved);
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
    const emit = (obj) => { if (!res.destroyed) res.write(JSON.stringify(obj) + '\n'); };
    emit({ type: 'start', replyId });
    let reply;
    try {
      reply = await work(emit);
    } catch (err) {
      logs.error('approval', err);
      reply = 'Something went wrong on my side, so I didn’t do it.';
    }
    convo.written(replyId, reply);
    emit({ type: 'text', text: reply });
    emit({ type: 'done', stopReason: 'end_turn', model: 'local' });
    res.end();
  }

  /**
   * The local answer to "Forget this?": no Claude call, but recorded like any reply.
   * `ticks` is what the page's card has ticked right now ({proposalId, factIds, passageIds}):
   * a spoken or typed yes does exactly what the Forget button would (BUG-44).
   */
  function answerForgetLocally(res, convo, text, answer, ticks) {
    const meta = convo.meta;
    const proposal = meta.pendingForget;
    let reply;
    let event;
    try {
      if (answer === 'yes') {
        const t = ticks && ticks.proposalId === proposal.id ? ticks : null;
        const strs = (a, n) => (Array.isArray(a) ? a.map((x) => String(x).slice(0, n)) : null);
        const out = forget(proposal, strs(t?.factIds, 20) || proposal.factIds, strs(t?.passageIds, 80));
        reply = out.kept ? 'OK, I’ll keep it.' : 'Done, I’ve forgotten it. I won’t bring it up again.';
        event = { type: 'memory', kind: out.kept ? 'kept' : 'forgotten', proposalId: proposal.id };
      } else {
        meta.pendingForget = null;
        reply = 'OK, I’ll keep it.';
        event = { type: 'memory', kind: 'kept', proposalId: proposal.id };
      }
    } catch (err) {
      logs.error('memory', err.kind === 'save' ? err.message : 'could not forget');
      reply = 'I couldn’t change my memory just now. Your Mac may be low on space.';
      if (isWindows(platform)) reply = windowsWording(reply);
      event = { type: 'memory', kind: 'failed' };
    }
    if (!meta.conversationId) meta.conversationId = memory.newConversationId();
    const saved = keep(() => memory.addTurn(meta.conversationId, { role: 'user', text }));
    const replyId = convo.begin(text, nowNote(), saved);
    convo.written(replyId, reply);
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store' });
    for (const obj of [{ type: 'start', replyId }, event, { type: 'text', text: reply }, { type: 'done', stopReason: 'end_turn', model: 'local' }]) {
      res.write(JSON.stringify(obj) + '\n');
    }
    res.end();
  }

  // ---- POST /api/tts: premium voice audio (MP3), streamed.
  async function tts(req, res, body) {
    const text = cutText(String(body.text || '').trim(), MAX_TEXT);
    const { voice } = services;
    if (!voice.enabled) { send(res, 409, { kind: 'off' }); return; }
    if (!text) { send(res, 400, { kind: 'empty' }); return; }
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableFinished) abort.abort(); });
    const out = await voice.speak(text, abort.signal);
    if (!out.ok) {
      if (out.kind === 'paused') { send(res, 409, { kind: 'paused' }); return; }   // monthly limit (AC-46)
      if (out.kind !== 'aborted') {
        logs.error('tts', `ElevenLabs ${out.status || ''} ${out.kind}: ${out.detail || out.error || ''}`);
        send(res, 502, { kind: out.kind });
      }
      return;
    }
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' });
    Readable.fromWeb(out.body).on('error', () => res.destroy()).pipe(res);
  }

  async function handle(req, res) {
    // Jarvis's page is never shown inside a frame of another page (BUG-72), so no other website can
    // trick a click onto one of its buttons (for example Approve or Send on an approval card).
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    try {
      const url = new URL(req.url, `http://localhost:${port}`);
      // Only this computer's own Jarvis page may use the server: blocks other websites from
      // quietly making paid requests through it.
      if (req.headers.host && !allowedHosts.has(req.headers.host)) { send(res, 403, { error: 'forbidden' }); return; }

      if (req.method === 'GET' && !url.pathname.startsWith('/api/')) { serveStatic(req, res, url.pathname); return; }

      if (req.method === 'GET' && url.pathname === '/api/health') {
        send(res, 200, { ok: true, app: 'jarvis', online: await isOnline() });
        return;
      }
      // The HUD panels: kinds, counts, times and status words only (server/hud.js). Read only.
      if (req.method === 'GET' && url.pathname === '/api/hud') {
        send(res, 200, hudData());
        return;
      }
      if (req.method === 'GET' && url.pathname === '/api/status') {
        send(res, 200, await status(url.searchParams.get('recheck') === '1'));
        return;
      }

      // Adding a file (the Memory page's Files tab): the raw bytes, not JSON. Only from this Mac's
      // own Jarvis page (the Origin must be there and be ours; another site can't send this type
      // without the browser asking first, and Jarvis never says yes to that).
      if (req.method === 'POST' && url.pathname === '/api/files/add') { await addFile(req, res); return; }

      if (req.method === 'POST') {
        // Every request that does or changes something must come from Jarvis's own page: Chrome always
        // sends the page's Origin on these fetches, so a missing one means another program or a trick
        // (tester round 25). The Host is checked above as well.
        const origin = req.headers.origin;
        const isJson = /^application\/json\b/i.test(req.headers['content-type'] || '');
        if (!origin || !allowedOrigins.has(origin) || !isJson) { send(res, 403, { error: 'forbidden' }); return; }
        const body = await readJson(req, BIG_BODY[url.pathname]);
        switch (url.pathname) {
          case '/api/chat': await chat(req, res, body); return;
          case '/api/tts': await tts(req, res, body); return;
          case '/api/spoken': {
            const convo = sessions.get(body.sessionId);
            const replyId = Number(body.replyId);
            if (body.discard) {
              convo.abandon(replyId);
              keep(() => memory.dropLastUserTurn(convo.meta.conversationId));
              send(res, 200, { ok: true });
              return;
            }
            const said = cutText(body.text || '', 20000);
            const ok = convo.spoken(replyId, said, !!body.interrupted);
            // Only what was actually said is saved (AC-7).
            if (ok && convo.meta.conversationId) {
              convo.savedAs(replyId, keep(() => memory.addTurn(convo.meta.conversationId, { role: 'assistant', text: said, interrupted: !!body.interrupted })));
            }
            send(res, 200, { ok });
            return;
          }
          case '/api/event': {
            // Only known names are logged, never free text (AC-57 diagnostics).
            if (EVENT_TYPES.includes(body.type)) {
              const ms = body.ms;
              const timed = typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms < 120000;
              logs.event?.(timed ? { type: body.type, ms: Math.round(ms) } : { type: body.type });
            }
            send(res, 200, { ok: true });
            return;
          }
          case '/api/warm': {
            // The owner has started talking: get the connections to Claude and the voice service
            // ready so the real requests don't wait for a fresh secure connection. Free lookups,
            // at most once every few seconds.
            if (Date.now() - lastWarm > 3000) {
              lastWarm = Date.now();
              services.brain.warm?.();
              services.voice.warm?.();
            }
            // The window opened, came back to the front or the owner started talking: make sure Claude
            // has Jarvis's fixed start cached (sent only if it may have expired; see brain.prime).
            if (body?.prime) {
              const model = MODEL_CHOICES.includes(body.model) ? body.model : services.config.model;
              services.brain.prime?.({ model }).catch(() => {});
            }
            send(res, 200, { ok: true });
            return;
          }
          case '/api/google/check': {
            // "Check again" after signing in to Google (AC-30): one tiny read, nothing shown.
            try {
              await googleReader.call('calendar events list', { calendarId: 'primary', maxResults: 1, timeMin: new Date().toISOString(), fields: 'items(id)' });
              void alerts.refreshCalendar({ force: true });   // heads-ups can come again
              // Cards that failed on the login are "Ready again": they need a fresh approval.
              send(res, 200, { ok: true, actions: approvals.readyAgain(String(body.sessionId || '')) });
            } catch (err) {
              send(res, 200, { ok: false, kind: err.kind || 'google-error' });
            }
            return;
          }
          case '/api/action': {
            // A click on an approval card (AC-32). Only from Jarvis's own page (checked above),
            // only for this window's card, and only once: a second click finds it already running.
            const decision = ['approve', 'draft', 'retry', 'cancel'].includes(body.decision) ? body.decision : null;
            if (!decision) { send(res, 400, { kind: 'bad' }); return; }
            const out = await approvals.decide(String(body.sessionId || ''), String(body.actionId || ''), decision, { by: 'click' });
            if (out.stale) { send(res, 409, { kind: 'stale', action: out.view || null }); return; }
            const a = out.action;
            send(res, 200, { ok: true, action: out.view, say: out.say, google: a.failure === 'google-login' ? 'login' : a.failure === 'google-permission' ? 'permission' : null });
            return;
          }
          case '/api/screen/stop': {
            // The Stop button or Esc in Jarvis's window, during a screen task or a website job.
            send(res, 200, { ok: screen.stop() || !!siteJobs?.stop() || !!siteCheck?.stop() });
            return;
          }
          case '/api/screen/browser': {
            // Settings' "Open Jarvis's browser", so the owner can sign in to sites there.
            if (!origin || !allowedOrigins.has(origin)) { send(res, 403, { error: 'forbidden' }); return; }
            send(res, 200, await screen.openBrowser());
            return;
          }
          case '/api/screen/decide': {
            // The owner's answer to a screen task's question ("I'm about to …. Okay?"): only from Jarvis's own
            // page, which always sends its Origin (checked here as well as above), and only for the
            // question waiting now. `answer` is what the owner said or typed, always classified in code
            // (screen/answer.js) and never stored; there is no other way to answer. Nothing else can.
            if (!origin || !allowedOrigins.has(origin)) { send(res, 403, { error: 'forbidden' }); return; }
            const answer = typeof body.answer === 'string' && body.answer.length <= 300 ? body.answer : null;
            if (answer == null) { send(res, 400, { kind: 'bad' }); return; }
            const how = body.how === 'voice' ? 'voice' : 'typed';
            const qid = String(body.id || '').slice(0, 20);
            // Website jobs' questions have ids starting with "w" ("Keep these changes. Okay?").
            const result = qid.startsWith('w') ? (siteJobs ? siteJobs.decide(qid, { answer, how }) : false) : screen.decide(qid, null, { answer, how });
            send(res, result ? 200 : 409, { ok: !!result, ...(result ? { result } : {}) });
            return;
          }
          // ---- Website jobs: the sites list in Settings (only from Jarvis's own page, which sends its Origin)
          case '/api/sites/list': {
            if (!origin || !allowedOrigins.has(origin)) { send(res, 403, { error: 'forbidden' }); return; }
            send(res, 200, { sites: siteStore ? siteStore.list() : [], available: !!siteStore });
            return;
          }
          case '/api/sites/add': {
            // Copies the folder the owner picked into Jarvis's data folder (never changing the original).
            if (!origin || !allowedOrigins.has(origin)) { send(res, 403, { error: 'forbidden' }); return; }
            if (sitesOff()) { send(res, 409, { ok: false, line: sitesOff() }); return; }
            if (!siteStore) { send(res, 409, { ok: false, line: 'Websites aren’t available here.' }); return; }
            if (siteJobs?.running || siteCheck?.running) { send(res, 409, { ok: false, line: 'Wait until the website job has finished.' }); return; }
            const out = await siteStore.add(String(body.name || '').slice(0, 100), String(body.folder || '').slice(0, 1000));
            send(res, out.ok ? 200 : 400, out);
            return;
          }
          case '/api/sites/choose': {
            // The Mac's folder picker; returns only the path the owner picked.
            if (!origin || !allowedOrigins.has(origin)) { send(res, 403, { error: 'forbidden' }); return; }
            if (sitesOff()) { send(res, 409, { ok: false, line: sitesOff() }); return; }
            if (!sites?.chooseFolder) { send(res, 409, { ok: false }); return; }
            send(res, 200, await sites.chooseFolder());
            return;
          }
          case '/api/activity/list': {
            // The Activity page (AC-35): read only.
            const rows = activity.list().slice(0, 1000).map((e) => ({ id: e.id, kind: e.kind, at: e.proposedAt, ...activityRow(e), card: e.card }));
            send(res, 200, { rows });
            return;
          }
          // ---- Step 4a: alerts, reminders and settings (all on this computer)
          case '/api/alerts/poll': {
            // The spend chip is kept up to date by the same regular ask, and agent jobs' cards and finished lines
            // come with it (silent in quiet hours, like alerts).
            const out = await alerts.poll();
            if (agentJobs) {
              const quiet = inQuietHours(clock.now(), alertSettings.get());
              out.alerts = [...out.alerts, ...agentJobs.views()];   // reminders and heads-ups stay on top (answered aloud)
              out.announce = [...out.announce, ...[...agentJobs.takeAnnouncements(), ...team.takeAnnouncements()].map((a) => ({ ...a, silent: quiet, quiet }))];
            }
            send(res, 200, { ...out, spend: spend.view() });
            return;
          }
          // ---- Agent jobs' cards: Stop, Open (the result file, with the opener), Dismiss. Only from Jarvis's own page.
          case '/api/agents/stop':
          case '/api/agents/open':
          case '/api/agents/dismiss': {
            if (!origin || !allowedOrigins.has(origin)) { send(res, 403, { error: 'forbidden' }); return; }
            const id = String(body.id || '').slice(0, 40);
            if (!agentJobs) { send(res, 409, { ok: false }); return; }
            if (url.pathname === '/api/agents/stop') { send(res, 200, { ok: agentJobs.stop(id) }); return; }
            if (url.pathname === '/api/agents/dismiss') { send(res, 200, { ok: agentJobs.dismiss(id) }); return; }
            const file = agentJobs.resultPath(id);
            const opened = file ? await opener.path(file) : { ok: false };
            send(res, opened.ok ? 200 : 409, { ok: !!opened.ok });
            return;
          }
          case '/api/alerts/act': {
            const act = ['dismiss', 'snooze', 'join', 'gotit'].includes(body.action) ? body.action : null;
            if (!act) { send(res, 400, { kind: 'bad' }); return; }
            const out = alerts.act(String(body.key || '').slice(0, 200), act);
            send(res, out.ok ? 200 : 409, out);
            return;
          }
          case '/api/alerts/brief': {
            const act = ['play', 'show'].includes(body.action) ? body.action : null;
            if (!act) { send(res, 400, { kind: 'bad' }); return; }
            const out = await alerts.openBrief(act);
            send(res, out.ok ? 200 : 409, out);
            return;
          }
          case '/api/reminders/list': {
            send(res, 200, reminderLists());
            return;
          }
          case '/api/reminders/change': {
            // The Reminders page's Edit (AC-38): a day, a time and the text, checked like Claude's.
            const r = reminders.get(String(body.id || ''));
            if (!r || !isOpen(r)) { send(res, 409, { kind: 'gone' }); return; }
            const text = String(body.text ?? '').trim();
            if (!text) { send(res, 400, { kind: 'no-text' }); return; }
            const w = resolveWhen({ date: String(body.day || ''), time: String(body.time || '') }, clock.now());
            if (w.error) { send(res, 400, { kind: w.code || 'bad' }); return; }
            const out = reminders.change(r.id, { text, dueAt: w.at });
            send(res, 200, { ok: true, reminder: reminderView(out, clock.now()) });
            return;
          }
          case '/api/reminders/delete':
          case '/api/reminders/undo': {
            const id = String(body.id || '');
            const out = url.pathname.endsWith('/undo') ? reminders.undoRemove(id) : reminders.remove(id);
            send(res, out ? 200 : 409, out ? { ok: true, reminder: reminderView(out, clock.now()) } : { kind: 'gone' });
            return;
          }
          // Calendar and email headlines for the HUD (docs/hud-headlines-plan.md). A POST, so it carries
          // Jarvis's own Origin (checked above for every POST; a browser sends none with a same-page GET).
          case '/api/hud/calendar': {
            send(res, 200, await headlines.view());
            return;
          }
          case '/api/settings/get': {
            send(res, 200, { settings: alertSettings.get(), spend: spend.view(), testMode: clock.testMode, ...(clock.testMode ? { now: clock.now(), offsetMs: clock.offsetMs } : {}) });
            return;
          }
          case '/api/settings/set': {
            const out = alertSettings.set(body.changes && typeof body.changes === 'object' ? body.changes : {});
            send(res, out.ok ? 200 : 400, { ...out, spend: spend.view() });
            return;
          }
          // ---- Step 4b: spending (all on this computer)
          case '/api/spend/get': {
            send(res, 200, { spend: spend.view() });
            return;
          }
          case '/api/spend/continue': {
            // "Continue this month anyway" (AC-46): only from their click on Jarvis's own page (checked above).
            const out = spend.continueAnyway();
            send(res, out.ok ? 200 : 409, { ...out, spend: spend.view() });
            return;
          }
          case '/api/test/spend': {
            // Test mode only (JARVIS_FAKE_BRAIN=1): pretend an amount was spent, to try the chip,
            // the 80% card and Paused. Refused otherwise.
            if (!clock.testMode) { send(res, 404, { error: 'not found' }); return; }
            const d = Number(body.dollars);
            if (!Number.isFinite(d) || d < 0 || d > 1000) { send(res, 400, { kind: 'bad' }); return; }
            spend.setTestDollars(d);
            send(res, 200, { ok: true, spend: spend.view() });
            return;
          }
          case '/api/test/clock': {
            // Test mode only (JARVIS_FAKE_BRAIN=1): move Jarvis's "now". Refused otherwise.
            if (!clock.testMode) { send(res, 404, { error: 'not found' }); return; }
            const before = clock.now();
            const ok = clock.set({ at: Number(body.at), addMs: Number(body.addMs), real: body.real === true });
            if (ok) { alerts.clockMoved(before); void alerts.refreshCalendar({ force: true }); }
            send(res, ok ? 200 : 400, { ok, now: clock.now(), offsetMs: clock.offsetMs });
            return;
          }
          case '/api/open-env': {
            send(res, 200, { ok: !!openEnv() });
            return;
          }
          case '/api/timing': {
            // Only real numbers count: a missing time (null) must not be logged as 0 ms (BUG-6).
            const ms = body.ms;
            if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 && ms < 120000) {
              const entry = { ms: Math.round(ms), kind: String(body.kind || 'voice').slice(0, 20), voice: String(body.voice || '').slice(0, 20) };
              if (EARS.includes(body.ears)) entry.ears = body.ears;
              const conf = body.parts?.fluxEotConfidence;
              if (typeof conf === 'number' && conf >= 0 && conf <= 1) entry.fluxEotConfidence = Math.round(conf * 100) / 100;
              // Where the time went (AC-3): each part is kept only if it is a real number.
              for (const k of TIMING_PARTS) {
                const v = body.parts?.[k];
                if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 120000) entry[k] = Math.round(v);
              }
              logs.timing(entry);
            }
            send(res, 200, { ok: true });
            return;
          }
          case '/api/log': {
            logs.error(`browser:${String(body.where || '').slice(0, 40)}`, String(body.message || '').slice(0, 2000));
            send(res, 200, { ok: true });
            return;
          }
          default:
            // The Memory page (AC-19, AC-21): /api/memory/...
            if (url.pathname.startsWith('/api/memory/')) { handleMemoryApi(url.pathname, body, res, memoryApi, send); return; }
            if (url.pathname.startsWith('/api/business/')) {
              const [code, out] = await businessApi(url.pathname.slice('/api/business/'.length), body);
              send(res, code, out);
              return;
            }
            // The Files tab: the list, and removing a file (its copy, text and index).
            if (url.pathname === '/api/files/list') { send(res, 200, { files: files.list() }); return; }
            if (url.pathname === '/api/files/remove') {
              const gone = files.remove(String(body.id || '').slice(0, 12));
              send(res, gone ? 200 : 404, { ok: !!gone });
              return;
            }
            break;
        }
      }
      send(res, 404, { error: 'not found' });
    } catch (err) {
      if (err.code === 400 || err.code === 413) { send(res, err.code, { error: 'bad request' }); return; }
      logs.error('server', err);
      if (!res.headersSent) send(res, 500, { error: 'server' });
      else res.end();
    }
  }

  /** GET /api/hud: kinds, counts, times and status words only (server/hud.js). */
  function hudData() {
    const t = clock.now();
    return hudView({
      now: t, tools: hudFeed.recent(), activity: activity.list(), reminders: reminders.all(),
      facts: memory.listFacts().length, files: files.list().length, google: alerts.calendarState,
      spendToday: daySpend.today(spend.view().total, t),
    });
  }

  /** The Reminders page (AC-38): coming up, soonest first; earlier (dismissed or missed), newest first. */
  function reminderLists() {
    const t = clock.now();
    const all = reminders.all();
    const coming = all.filter((r) => ['pending', 'snoozed', 'showing'].includes(r.state)).sort((a, b) => a.dueAt - b.dueAt);
    const earlier = all.filter((r) => ['dismissed', 'missed'].includes(r.state)).sort((a, b) => b.dueAt - a.dueAt).slice(0, 30);
    return { coming: coming.map((r) => reminderView(r, t)), earlier: earlier.map((r) => reminderView(r, t)) };
  }

  // WebSocket upgrades: only /api/listen (natural listening), from Jarvis's own page.
  handle.upgrade = listen.upgrade;
  // server/index.js reads the calendar every few minutes while Jarvis runs (meeting heads-ups).
  handle.alerts = alerts;
  handle.spend = spend;
  handle.screen = screen;
  handle.siteJobs = siteJobs;
  handle.siteCheck = siteCheck;
  handle.agentJobs = agentJobs;
  handle.team = team;
  handle.autopilot = autopilot;
  return handle;
}
