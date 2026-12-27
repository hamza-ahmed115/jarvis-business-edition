// Starts Jarvis: the local server on this Mac, then opens the window in Chrome (AC-49).
// Messages here are the ones designed in docs/wireframes/setup.html (frames 1 to 3).

import { createOpener, createFakeOpener } from './mac-open.js';
import { createWindowsOpener, createFakeWindowsOpener } from './win-open.js';
import { isWindows, openJarvisWindow, folderWarning, windowsWording, windowsChromePlaces } from './windows.js';
import { checkWindowsSandbox } from './sites/win-sandbox.js';
import { createFileStore } from './files/store.js';
import http from 'node:http';
import { fakeWebFetch, fakeCertInfo } from './business/fake-web.js';
import { renderWithChrome } from './business/web.js';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { PROJECT_DIR, DATA_DIR } from './config.js';
import { createMemoryStore } from './memory.js';
import { createApp, readSettings } from './app.js';
import fs from 'node:fs';
import { createFakeBrain, createFakeScreenClient } from './fake-brain.js';
import Anthropic from '@anthropic-ai/sdk';
import { createChromeHands, launchChrome } from './screen/chrome-hands.js';
import { createFakeChrome } from './screen/fake-chrome.js';
import { openFakeDeepgram } from './fake-ears.js';
import { createGoogle, createGoogleWriter } from './google.js';
import { createActivity } from './activity.js';
import { createLogs, ensurePrivateDir } from './logs.js';
import { createReminderStore } from './reminders.js';
import { createSettingsStore, CALENDAR_EVERY_MS } from './alerts.js';
import { createClock } from './test-clock.js';
import { createSpendMeter } from './spend.js';
import { MAX_CALLS_PER_REPLY } from './brain.js';
import { createBusinessStore } from './business/store.js';
import { createSiteStore } from './sites/store.js';
import { createRunner } from './sites/exec.js';
import { chooseFolder } from './sites/choose.js';
import { loadSdkQuery } from './sites/runner.js';
import { createFakeSdkQuery, createFakePlannerClient } from './sites/fake-agent.js';
import { createFakeAgentQuery, createFakeCheckClient } from './agents/fake-agent.js';

// Test mode (JARVIS_FAKE_BRAIN=1) never reads or writes the real .env: it has its own settings
// file in business-data/test-mode/, so trying the setup screen can't change real keys.
const fakeMode = process.env.JARVIS_FAKE_BRAIN === '1';
const envFile = fakeMode ? path.join(DATA_DIR, 'test-mode', 'test-settings.env') : path.join(PROJECT_DIR, '.env');
const settings = readSettings(envFile);
const port = settings.port;
const url = `http://localhost:${port}`;

function openInBrowser() {
  if (!settings.openBrowser) return;
  if (isWindows()) { openJarvisWindow(url); return; }
  if (process.platform !== 'darwin') { console.log(`Open this address in Chrome: ${url}`); return; }
  // Prefer Chrome (the voice features are built for it); fall back to the default browser.
  execFile('open', ['-a', 'Google Chrome', url], (err) => { if (err) execFile('open', [url], () => {}); });
}

async function alreadyRunning() {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    const body = await res.json();
    return body && body.app === 'jarvis';
  } catch {
    return false;
  }
}

console.log('Starting Jarvis…');
if (isWindows()) {
  const warning = folderWarning(PROJECT_DIR, { home: os.homedir() });
  if (warning) console.log(`\n*** ${warning} ***\n`);
}
const words = (text) => (isWindows() ? windowsWording(text) : text);
// JARVIS_FAKE_BRAIN=1 swaps Claude for a free stand-in (for testing the window without a key).
const fake = process.env.JARVIS_FAKE_BRAIN === '1';
if (fake) console.log('(Test mode: using the stand-in brain, not Claude.)');
// The stand-in brain comes with stand-in ears (server/fake-ears.js): nothing is sent to Deepgram.
// Memory (Step 2) lives in business-data/, on this Mac only. Test mode keeps its own, so stand-in
// chats never mix with real memory.
const dataRoot = path.join(DATA_DIR, ...(fake ? ['test-mode'] : []));
const memory = createMemoryStore({ root: dataRoot });
// The Activity record (AC-35): what Jarvis proposed and did, on this Mac only.
const activity = createActivity({ root: dataRoot });
// Test mode reads made-up calendar and email from a stand-in gws (server/fake-gws.js), never the
// real Google, unless GWS_PATH is set in the shell that starts it. Writes in test mode always go to
// the stand-in, whatever GWS_PATH says: approved "sends" and calendar changes are only written into
// business-data/test-mode/fake-gws-writes.jsonl.
const logs = createLogs();
// Step 4a: reminders (business-data/reminders/) and alert settings (business-data/settings.json), on this Mac only.
// In test mode Jarvis's "now" can be moved from the Settings page; otherwise it is the Mac's clock.
const clock = createClock({ testMode: fake });
const reminders = createReminderStore({ root: dataRoot, now: clock.now, logs });
const alertSettings = createSettingsStore({ root: dataRoot, logs });
// Step 4b: this month's estimated spend (business-data/spend/YYYY-MM.json): counts and amounts only.
const spend = createSpendMeter({ root: dataRoot, settings: alertSettings, now: clock.now, logs, safetyCap: MAX_CALLS_PER_REPLY });
if (fake && !process.env.FAKE_GWS_RECORD) process.env.FAKE_GWS_RECORD = path.join(dataRoot, 'fake-gws-writes.jsonl');
const fakeGwsPath = () => process.env.GWS_PATH || path.join(PROJECT_DIR, 'server', 'fake-gws.js');
// Business Edition: the owner's details and the About your business page (business-data/business/).
// business-data/ gets its own .gitignore ("*") before anything is saved in it.
ensurePrivateDir(DATA_DIR);
if (fakeMode) fs.mkdirSync(path.dirname(envFile), { recursive: true, mode: 0o700 });
const business = createBusinessStore({ root: dataRoot, logs, now: clock.now });
// File memory: files the owner adds (business-data/files/), searched and read here, a part at a time.
const files = createFileStore({ root: dataRoot, logs });
// Opening web pages, files, folders and apps (server/mac-open.js). Test mode only records what it
// would have opened (business-data/test-mode/opened.jsonl) and opens nothing.
const openedFile = path.join(dataRoot, 'opened.jsonl');
const opener = isWindows()
  ? (fake ? createFakeWindowsOpener({ record: openedFile }) : createWindowsOpener())
  : (fake ? createFakeOpener({ record: openedFile }) : createOpener());
// Screen tasks (server/screen/): Jarvis's own Chrome window, with its own profile in business-data/jarvis-chrome
// (never the owner's normal Chrome), driven through a private pipe. Test mode uses a pretend Chrome that
// only records what it would have done (business-data/test-mode/screen-actions.jsonl), and a free stand-in Claude.
const chromePath = isWindows() ? windowsChromePlaces().find((p) => fs.existsSync(p)) || windowsChromePlaces()[0] : settings.chromePath;
const screenHands = fake
  ? createChromeHands({ launch: createFakeChrome({ record: path.join(dataRoot, 'screen-actions.jsonl') }).launch, mediaType: 'image/svg+xml', notifier: () => {} })
  : createChromeHands({ launch: () => launchChrome({ chromePath, profileDir: path.join(dataRoot, 'jarvis-chrome') }) });
const makeScreenClient = fake
  ? () => createFakeScreenClient()
  // A long screen request with screenshots can take a while; one retry, like the chat brain.
  : (config) => (config?.anthropicKey ? new Anthropic({ apiKey: config.anthropicKey, timeout: 60_000, maxRetries: 1 }) : null);
// Website jobs (server/sites/): Jarvis's own copies of the owner's sites in business-data/sites, a work copy per job in
// business-data/site-jobs (deleted when the job ends). git, npm and Chrome only ever run inside those two folders.
// Test mode keeps its own copies (business-data/test-mode/...) and uses a pretend Agent SDK and planner (free).
const sitesRoot = path.join(dataRoot, 'sites');
const jobsRoot = path.join(dataRoot, 'site-jobs');
const runSite = createRunner({ roots: [sitesRoot, jobsRoot] });
const sites = {
  store: createSiteStore({ root: dataRoot, run: runSite, logs, guarded: [PROJECT_DIR] }),
  run: runSite, jobsRoot, chromePath, chooseFolder,
  getQuery: fake ? async () => createFakeSdkQuery() : loadSdkQuery,
  ...(fake ? { makeClient: () => createFakePlannerClient(), getApiKey: () => 'test-mode' } : {}),
};
// Jarvis's own agents (server/agents/): each job's folder and result in business-data/agent-work (the SDK's run folder
// inside it is deleted when the job ends). Test mode keeps its own (business-data/test-mode/agent-work) and uses a
// pretend Agent SDK (free).
const agents = {
  root: path.join(dataRoot, 'agent-work'),
  getQuery: fake ? async () => createFakeAgentQuery() : loadSdkQuery,
  ...(fake ? { getApiKey: () => 'test-mode', makeClient: () => createFakeCheckClient() } : {}),
};
const app = createApp({
  port, memory, logs, activity, clock, reminders, alertSettings, alertsRoot: dataRoot, spend, business,
  files, opener, screenHands, makeScreenClient, sites, agents,
  // Keys pasted on the setup screen go into this project's .env (a copy of the old one is kept as .env.backup).
  envPath: envFile, businessRoot: dataRoot, listenAddress: () => server.address()?.address || null,
  loadSettings: () => readSettings(envFile),
  setupChecks: fake ? 'fake' : 'real',
  // Test mode: a stand-in website, certificate and domain registry, so nothing leaves this computer.
  // Real use: sites built with JavaScript are read through Chrome in the background.
  ...(fake ? { webFetch: fakeWebFetch, certInfo: fakeCertInfo } : { webRender: (url) => renderWithChrome(url) }),
  ...(fake ? {
    makeBrain: () => createFakeBrain(), openUpstream: openFakeDeepgram, fakeEars: true,
    google: createGoogle({ gwsPath: fakeGwsPath, logs }), googleWriter: createGoogleWriter({ gwsPath: () => path.join(PROJECT_DIR, 'server', 'fake-gws.js'), logs }),
  } : {}),
});
// A website job's work copy left behind when Jarvis was closed mid-job is removed now.
app.siteJobs?.tidyUp().catch((err) => logs.error('sites', `tidying old website jobs failed (${err.code || 'error'})`));
// An agent job's run folder left behind when Jarvis was closed mid-job is removed now (its results stay).
try { app.agentJobs?.tidyUp(); } catch (err) { logs.error('agents', `tidying old agent jobs failed (${err.code || 'error'})`); }
// Windows: website jobs and agents' scripts stay off until the locked-down space has been seen to work (win-sandbox.js).
if (isWindows() && !fake) checkWindowsSandbox({ dataRoot, folders: [sitesRoot, jobsRoot, agents.root], logs });
const server = http.createServer(app);
// Meeting heads-ups (AC-41): the main calendar is read every few minutes while Jarvis runs (read only).
setInterval(() => { app.alerts.refreshCalendar().catch(() => {}); }, CALENDAR_EVERY_MS).unref();
// Jobs at their set times, and the few things the owner let Jarvis start alone (server/autopilot/; all off at first).
setInterval(() => { app.autopilot.tick().catch((err) => logs.error('autopilot', err.code || 'tick failed')); }, 60_000).unref();
server.on('upgrade', app.upgrade);

server.on('error', async (err) => {
  if (err.code === 'EADDRINUSE' && await alreadyRunning()) {
    console.log('Jarvis is already running. Opening it in your browser.');
    console.log('You can close this extra window.');
    openInBrowser();
    process.exit(0);
  }
  console.log('');
  console.log('Jarvis couldn’t start.');
  if (err.code === 'EADDRINUSE') {
    console.log(words(`Something else on your Mac is using the address Jarvis needs (port ${port}).`));
  } else {
    console.log(`Something went wrong while starting (${err.code || err.message}).`);
  }
  console.log('');
  console.log('What to do:');
  console.log('1. Close any other Jarvis windows.');
  console.log('2. Double-click Start Jarvis again.');
  console.log(words('3. If that doesn’t work, restart your Mac and try once more.'));
  process.exit(1);
});

// Listen on this Mac only: nothing on the network can reach Jarvis.
server.listen(port, '127.0.0.1', () => {
  console.log('Ready. Jarvis is open in your browser.');
  console.log(`If it didn’t open, go to: ${url}`);
  console.log('');
  console.log('Keep this window open while you use Jarvis.');
  console.log('To stop Jarvis, close this window.');
  openInBrowser();
});

function shutdown() {
  // Jarvis's own Chrome closes with Jarvis.
  Promise.resolve(app.screen.close()).catch(() => {}).finally(() => server.close(() => process.exit(0)));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGHUP', shutdown); // the Terminal window was closed
