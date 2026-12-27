// Jarvis main window: wires the HUD, the screen, the voice layer and the conversation.

import { HudEngine, createHudPanels } from './hud.js';
import { shownStats, loadStats } from './hud-stats.js';
import { createStage } from './stage.js';
import { connectControlsBar } from './controls-bar.js';
import { connectMoreMenu } from './more-menu.js';
import { createStatsEditor } from './stats-editor.js';
import { createSettings } from './chat-mode.js';
import { createUI, GWS_LOGIN } from './ui.js';
import { createConversation } from './conversation.js';
import { chooseVoice, wantsFlux } from './voice/index.js';
import { browserEarSupported } from './voice/browser.js';
import { getHud, hudCalendarFeed, onStepEvent } from './api.js';
import { brain, getStatus, getHealth, logProblem, setModel, onMemoryEvent, onGoogleEvent, onActionEvent, setForgetTicks, memoryApi, checkGoogle, decideAction, activityList, onAlertEvent, setAlertTop, alertsApi, remindersApi, settingsApi, onSpendEvent, spendApi, filesApi, onScreenEvent, screenApi, onSiteEvent, sitesApi, agentsApi, onPageEvent } from './api.js';
import { createScreenUI } from './screen-ui.js';
import { createSitePreview } from './site-preview.js';
import { chipLook, voicesNeedReload } from './spend-notes.js';
import { createMemoryPage } from './memory-page.js';
import { createActivityPage } from './activity-page.js';
import { createRemindersPage } from './reminders-page.js';
import { createSettingsPage } from './settings-page.js';
import { createAlertCards } from './alerts.js';
import { reminderNoteText } from './alert-notes.js';
import { modelMenu, MODEL_HINT, MODEL_KEY } from './models.js';
import { createSetup } from './setup.js';
import { createBusinessPage, bizPost } from './business-page.js';
import { createAgentsTab } from './agents-tab.js';
import { createAutopilotTab } from './autopilot-tab.js';
import { createSecurityTab } from './security-tab.js';
import { createLeadsTab } from './leads-tab.js';
import { createWebsiteTab } from './website-tab.js';
import { createQuotesTab } from './quotes-tab.js';
import { createPrivacyTab } from './privacy-tab.js';
import { currentSessionId } from './api.js';
import { needsSetup } from './setup-steps.js';
import { createKeyHandler } from './keys.js';
import { createHudInfo } from './hud-info.js';
import { createSideSheet, createTodayPage } from './side-sheet.js';
import { createHelp } from './help.js';
import { forThisComputer, wordPage } from './windows-words.js';

const $ = (id) => document.getElementById(id);
wordPage(document.body);
const settings = createSettings(window.localStorage);
const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const reduced = () => reducedQuery.matches;          // Reduce motion: the Mac's setting
const engine = HudEngine($('hud'));
const panels = createHudPanels($('hudRoot'), { reduced });
const stage = createStage({ engine, panels, reduced });
// The HUD panels' real information (js/hud-info.js): kinds, counts, times and status words only.
const hudInfo = createHudInfo({ root: $('hudRoot'), settings, getHud, getCalendar: hudCalendarFeed, onData: (hud) => showHudData(hud) });
onStepEvent((n) => hudInfo.setSteps(n));
const EXAMPLES = ['What can you do?', 'Tell me something interesting', 'Help me plan a calm morning'];

// Technical problems go to the log file on the Mac, never on screen.
window.addEventListener('error', (e) => logProblem('page', `${e.message} @ ${e.filename}:${e.lineno}`));
window.addEventListener('unhandledrejection', (e) => logProblem('promise', e.reason && (e.reason.stack || e.reason)));

let controller = null;
let voice = null;
let provider = null;
let fluxWanted = false;    // natural listening (Deepgram Flux) was chosen when the window opened

const ui = createUI({
  engine, panels, stage,
  settings,
  onLatency: (ms) => hudInfo.noteReply(ms),
  onNotice: (kind, shown) => { if (kind === 'voice-out') hudInfo.setServices({ voiceOut: shown }); },
  onAction(action, arg) {
    if (!controller) return;
    if (action === 'talk') controller.toggleTalk();
    else if (action === 'retry') controller.retry();
    else if (action === 'wait') controller.keepWaiting();
    else if (action === 'example') controller.sendTyped(arg);
    else if (action === 'setup') openSetup(true);
    else if (action === 'check-connection') checkConnection();
    else if (action === 'open-conversation') sideSheet.open('memory', { conversationId: arg });
    else if (action === 'google-check') checkGoogleAgain();
    else if (action === 'copy-gws') navigator.clipboard?.writeText(GWS_LOGIN).then(() => ui.toast('Copied.'), () => {});
    // Step 4b, the Paused notice (AC-46). Continuing past the limit always needs this second click.
    else if (action === 'spend-raise') sideSheet.open('settings', { limit: true });
    // The question takes the Paused notice's place (one amber notice at a time), and Cancel puts it back.
    else if (action === 'spend-continue') { ui.clearBanner('spend-paused'); ui.banner('spend-confirm', lastSpend || {}); }
    else if (action === 'spend-confirm-cancel') { ui.clearBanner('spend-confirm'); if (lastSpend?.state === 'paused') ui.banner('spend-paused', lastSpend); }
    else if (action === 'spend-continue-yes') continueAnyway();
  },
});

// ---------------------------------------------------------------- calendar and email (Step 3a)
// The email list for "anything important?" (AC-25), and the Google login notice (AC-30).
onGoogleEvent((ev) => {
  if (ev.type === 'emails') ui.emailList(ev);
  else if (ev.type === 'google' && ev.kind === 'login') ui.banner('google-login');
  else if (ev.type === 'google' && ev.kind === 'permission') ui.banner('google-permission');
});
/** "Check again" on the Google notice: no restart needed, the next question just works. */
async function checkGoogleAgain() {
  const out = await checkGoogle();
  if (out.ok) {
    ui.clearBanner('google-login'); ui.clearBanner('google-permission'); ui.toast('Google is connected again.');
    // A card that failed on the login is "Ready again": it needs a fresh approval (approval.html K).
    for (const v of out.actions || []) ui.actionCard(v);
  }
  else if (out.kind === 'google-login') ui.toast('Google’s still signed out.');
  else ui.toast('Google didn’t respond. Try again in a minute.');
}

// ---------------------------------------------------------------- approval cards (Steps 3b, 3c)
// The card comes with a reply; its buttons go straight to the server, which runs it once. Jarvis
// then says the result in the words the server chose.
onActionEvent((view) => { ui.actionCard(view); hudInfo.soon(); });
ui.onActionButton(async (actionId, decision) => {
  if (decision === 'google-signin') { ui.banner('google-login'); return; }
  if (decision === 'google-permission') { ui.banner('google-permission'); return; }
  const out = await decideAction(actionId, decision);
  hudInfo.soon();                                    // the Activity panel shows the result
  if (out.error) {
    if (out.action) ui.actionCard(out.action);       // it had already been answered, or timed out
    // No answer from Jarvis's helper: it may or may not have run, so don't guess. Activity will show it.
    else ui.toast('Jarvis didn’t answer, so I can’t tell yet whether that went through. The Activity page will show it.');
    return;
  }
  ui.actionCard(out.action);
  if (out.google === 'login') ui.banner('google-login');
  if (out.google === 'permission') ui.banner('google-permission');
  if (out.say) controller?.sayLine(out.say);
});

// ---------------------------------------------------------------- Activity page (AC-35)
const activityPage = createActivityPage({ root: $('activity'), list: activityList });

// ---------------------------------------------------------------- reminders and alerts (Step 4a)
// Alert cards come under the top bar; the server decides what is due and words them (server/alerts.js).
const remindersPage = createRemindersPage({ root: $('reminders'), api: remindersApi });
// Business Edition: the Business page (About your business, Setup, and the business tabs).
const businessPage = createBusinessPage({
  root: $('business'),
  tabs: [
    createAgentsTab({ sessionId: currentSessionId }),
    createAutopilotTab(),
    // "Send…" on a lead closes the page and shows the usual email approval card under Jarvis.
    createLeadsTab({ sessionId: currentSessionId, onCards: (views) => views.forEach((v) => ui.actionCard(v)) }),
    createWebsiteTab(),
    createQuotesTab({ sessionId: currentSessionId, onCards: (views) => views.forEach((v) => ui.actionCard(v)) }),
    createSecurityTab(),
    createPrivacyTab(),
  ],
});
// Feature 9: a small "Need help?" link at the foot of the Business page. It opens the support
// community, where the support team picks up posts. The address comes from business-edition.json; no address, no link.
bizPost('owner/get').then((out) => {
  const url = /^https:\/\//.test(out.helpUrl || '') ? out.helpUrl : '';
  businessPage.setHelpLink((sheet) => {
    const a = sheet.querySelector('.helplink');
    if (!a || !url) return;
    a.href = url;
    a.textContent = 'Need help? Post in our free Skool community and our support team will pick it up.';
    a.hidden = false;
  });
}).catch(() => { /* no link */ });

// Feature 6: the website check runs by itself when Jarvis opens (the server keeps it to about once
// a day). Only problems are mentioned, as one line in the transcript.
setTimeout(async () => {
  try {
    const out = await bizPost('website/check', { auto: true });
    if (out.ok && !out.reused && (out.bad || out.warn)) ui.note(`Website check: ${out.summary} See Business, then Website, for what to do.`);
  } catch { /* the Website tab can still run it */ }
}, 4000);
const alertCards = createAlertCards({
  notices: $('notices'), api: alertsApi, agents: agentsApi, controller: () => controller, settings, ui, stage,
  onSpend: (v) => showSpend(v), openSettings: () => sideSheet.open('settings', { limit: true }),
  busyScreen: () => setup.visible,
});
setAlertTop(() => alertCards.topKey());
const settingsPage = createSettingsPage({
  root: $('settings'), api: settingsApi, sites: sitesApi, onChange: () => { void alertCards.refresh(); remindersPage.refresh(); hudInfo.soon(); },
  onSpend: (v) => showSpend(v), onClose: () => showSpend(lastSpend),
});

// ---------------------------------------------------------------- spending (Step 4b, AC-44 to AC-46)
// The chip under the clock is always visible and opens Settings at Spending. At the monthly limit the
// presence says "Paused" and a notice explains why, with Raise the limit / Continue this month anyway.
// The server enforces the limit itself; this is what the owner sees.
let lastSpend = null;
let pausedAtLoad = false;  // the window chose the free voices because the limit was reached
let paidKeys = false;      // ElevenLabs or Deepgram is set up, so the voices differ when paused
let pausedNoticeUp = false;
$('spendChip').addEventListener('click', (e) => { if (e.detail > 0) e.currentTarget.blur(); sideSheet.open('settings'); });
onSpendEvent((v) => showSpend(v));

// Screen tasks: progress strip with Stop, Jarvis's question (answered aloud or typed), last line (server/screen/).
// The owner's answer is routed by the conversation controller, which exists once the window has started.
const screenAnswers = {
  get inConversation() { return !!controller?.inConversation; },
  askAnswer: (q) => controller?.askAnswer(q),
  resumeAnswer: (id) => controller?.resumeAnswer(id),
  endAnswer: (id) => controller?.endAnswer(id),
};
const screenUI = createScreenUI({ doc: document, stage, api: screenApi, answers: screenAnswers });
onScreenEvent((ev) => screenUI.handle(ev));
// Website jobs: the before and after pictures while Jarvis asks whether to keep the changes (server/sites/).
const sitePreview = createSitePreview({ doc: document });
onSiteEvent((ev) => sitePreview.handle(ev));
function showSpend(v) {
  if (!v) return;
  lastSpend = v;
  const chip = chipLook(v);
  const b = $('spendChip');
  b.textContent = chip.text;
  b.className = `spendchip ${chip.cls}`.trim();
  b.setAttribute('aria-label', `Spending this month: ${chip.text}. Opens Settings.`);
  const paused = v.state === 'paused';
  ui.setPaused(paused);
  // Shown once when paused (not redrawn by every regular ask), gone once paid requests are allowed.
  if (paused && !pausedNoticeUp) ui.banner('spend-paused', v);
  else if (!paused && pausedNoticeUp) { ui.clearBanner('spend-paused'); ui.clearBanner('spend-confirm'); }
  pausedNoticeUp = paused;
  hudInfo.setServices({ paused, spend: { state: v.state, percent: v.percent } });
  // Voices are picked when the window opens: change them by reloading, but only when nothing is going on.
  if (voicesNeedReload({ pausedAtLoad, paidKeys, view: v }) && controller && !controller.busy && !controller.inConversation
    && !sideSheet.visible && !setup.visible && !statsEditor.visible) location.reload();
}
async function continueAnyway() {
  const out = await spendApi.continue();
  ui.clearBanner('spend-confirm');
  if (out.error && !out.spend) { ui.toast('Jarvis didn’t answer. Try again in a moment.'); return; }
  showSpend(out.spend);
  if (!out.error) ui.toast('OK. I’ll carry on until the month ends.');
}
onAlertEvent((ev) => {
  hudInfo.soon();
  if (ev.type === 'reminder') { ui.reminderNote(reminderNoteText(ev), ev.kind === 'cancelled' ? null : () => sideSheet.open('reminders')); remindersPage.refresh(); }
  else if (ev.type === 'alert') alertCards.fromReply(ev);
});

// ---------------------------------------------------------------- memory (Step 2, AC-15 to AC-22)
const memoryPage = createMemoryPage({ root: $('memory'), api: memoryApi, files: filesApi });

// ---------------------------------------------------------------- one side sheet for all pages
// Today, Business, Reminders, Memory, Activity and Settings are tabs in one sheet on the right; the HUD moves left
// and keeps working. With the chat set to Full, it steps down to Line while the sheet is open.
const todayPage = createTodayPage({ root: $('today'), getData: () => hudInfo.data });
let chatSteppedDown = false;
const sideSheet = createSideSheet({
  root: $('side'), stage,
  pages: { today: todayPage, business: businessPage, reminders: remindersPage, memory: memoryPage, activity: activityPage, settings: settingsPage },
  onChange(name) {
    if (name && ui.mode === 'open') { chatSteppedDown = true; ui.setMode('caption', { remember: false }); }
    else if (!name && chatSteppedDown) { chatSteppedDown = false; ui.setMode(settings.chatMode, { remember: false }); }
  },
});
// "Show me my agents": Jarvis opens the page. After a change by voice, a page that is already open shows it.
onPageEvent((ev) => {
  if (ev.close) sideSheet.close();
  else if (ev.open) {
    sideSheet.open(ev.open, ev.tab || undefined);
    // Opened by voice: nothing in the page keeps the focus, so Space still talks to Jarvis.
    setTimeout(() => { if (sideSheet.visible && document.activeElement?.closest?.('#side') && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) document.activeElement.blur(); }, 400);
  } else if (ev.refresh === 'settings') { settingsPage.refresh(); void alertCards.refresh(); }
  else if (ev.refresh) void businessPage.refresh(ev.refresh);
});
/** After each look at the HUD's numbers: the amber count on Reminders (reminders on screen now) and the Today tab. */
function showHudData(hud) {
  const due = hud?.reminders?.due || 0;
  for (const b of document.querySelectorAll('[data-badge="reminders"]')) { b.textContent = String(due); b.hidden = !due; }
  todayPage.refresh();
}

const FORGOT = 'Done, I’ve forgotten it. I won’t bring it up again.';
const KEPT = 'OK, I’ll keep it.';

async function undoSave(changeId) {
  const out = await memoryApi.undo(changeId);
  if (!out.error) ui.memoryUndone(changeId);
}

// Events that arrive with a reply: saved / updated / undone notes, the "Forget this?" card,
// and which past conversation an answer came from.
const FORGET_CARD_MS = 2 * 60 * 1000;   // the same as the server's: the card then no longer counts
setForgetTicks(() => ui.forgetSelection());
onMemoryEvent((ev) => {
  hudInfo.soon();
  if (ev.type === 'memory') {
    if (ev.kind === 'undone') ui.memoryUndone(ev.changeId);
    else if (ev.kind === 'forgotten' || ev.kind === 'kept' || ev.kind === 'expired') ui.closeForgetCard(ev.proposalId);
    else if (ev.kind === 'unreadable') ui.banner('memory-unreadable', { file: ev.file, blocked: ev.blocked });
    else ui.memoryNote(ev, undoSave);
  } else if (ev.type === 'forget') {
    setTimeout(() => ui.closeForgetCard(ev.proposalId), FORGET_CARD_MS);
    ui.forgetCard(ev, {
      async onForget(proposalId, factIds, passageIds) {
        const out = await memoryApi.forget(proposalId, 'forget', factIds, passageIds);
        ui.closeForgetCard(proposalId);
        if (out.error === 'stale') return;           // the card had already ended; nothing changed
        // Nothing ticked: nothing was deleted, so say so plainly.
        controller?.sayLine(out.error ? forThisComputer('I couldn’t change my memory just now. Your Mac may be low on space.') : (out.kept ? KEPT : FORGOT));
      },
      async onKeep(proposalId) {
        const out = await memoryApi.forget(proposalId, 'keep');
        ui.closeForgetCard(proposalId);
        if (out.error !== 'stale') controller?.sayLine(KEPT);
      },
    });
  } else if (ev.type === 'source') {
    ui.memorySource(ev.conversation);
  }
});

// ---------------------------------------------------------------- setup and start
const setup = createSetup({
  settings,
  onDone(status) {
    // A premium voice key added during setup means a different voice provider: start fresh.
    const nowPremium = status && status.voice && status.voice.premium && status.voice.status === 'ok';
    if (provider && (nowPremium ? 'elevenlabs' : 'browser') !== provider) { location.reload(); return; }
    // The same for a natural listening key added (or fixed) during setup.
    if (provider && wantsFlux(status) !== fluxWanted) { location.reload(); return; }
    ui.welcome(EXAMPLES);
    help.maybeShowTips();
  },
});

async function openSetup(recheck) {
  try {
    const status = await getStatus(recheck);
    await setup.show(status);
  } catch {
    showStopped(true);
  }
}

function startConversationEngine(status) {
  fluxWanted = wantsFlux(status);
  // If natural listening fails, Chrome's takes over and a short notice says so.
  // (At the monthly limit the Paused notice already says why, so no second notice then.)
  voice = chooseVoice(status, { onEarsFallback: (kind) => {
    hudInfo.setServices({ earsFellBack: true });
    if (kind !== 'flux-paused') ui.banner('ears-fallback', { key: kind === 'flux-key' });
  } });
  provider = voice.provider;
  controller = createConversation({
    ui,
    mic: voice.mic,
    ear: voice.ear,
    mouth: voice.mouth,
    brain: { ...brain, timing: (ms, kind, parts) => brain.timing(ms, kind, provider, parts) },
    clock: { now: () => performance.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) },
    settings,
  });
  ui.setInterruptBy(voice.mouth.echoCancelled ? 'voice' : 'key');
  setInterval(() => controller.tick(performance.now()), 30);
  if (!browserEarSupported && !fluxWanted) ui.banner('no-voice-in');
}

// ---------------------------------------------------------------- talking-model menu (AC-55)
function setupModelMenu(envModel) {
  const sel = $('modelSel');
  const { selected, options } = modelMenu(settings.get(MODEL_KEY, ''), envModel);
  sel.textContent = '';
  const hint = document.createElement('option');
  hint.disabled = true;
  hint.textContent = MODEL_HINT;                     // shown at the top of the open menu
  sel.appendChild(hint);
  for (const m of options) {
    const o = document.createElement('option');
    o.value = m.id;
    o.textContent = m.label;
    sel.appendChild(o);
  }
  sel.value = selected;
  setModel(selected);
  let byPointer = false;
  sel.addEventListener('pointerdown', () => { byPointer = true; });
  sel.addEventListener('change', () => {
    settings.set(MODEL_KEY, sel.value);              // remembered after a restart
    setModel(sel.value);                             // used from the owner's next sentence
    hudInfo.setServices({ model: sel.value || envModel });
    if (byPointer) sel.blur();                       // so Space goes back to Talk / interrupt
    byPointer = false;
  });
}

async function start() {
  let status;
  try {
    status = await getStatus(false);
  } catch {
    status = { claude: 'unreachable', voice: { premium: false, status: 'missing' } };
  }
  setupModelMenu(status.model);
  pausedAtLoad = status.spend?.state === 'paused';
  paidKeys = !!status.voice?.paidKeys;
  startConversationEngine(status);
  hudInfo.setServices({
    claude: status.claude, model: $('modelSel').value || status.model, muted: settings.muted,
    voice: provider, voiceKey: status.voice?.status, ears: fluxWanted ? 'flux' : 'chrome', earsKey: status.voice?.ears?.status,
  });
  hudInfo.start();
  showSpend(status.spend);
  if (needsSetup(status, { setupDone: settings.setupDone })) await setup.show(status);
  else { ui.welcome(EXAMPLES); help.maybeShowTips(); }
  checkConnection();
  alertCards.start();
}

// ---------------------------------------------------------------- controls
const barState = connectControlsBar({ bar: $('bar'), menu: $('modelSel') });
connectMoreMenu({ settings, onPanels: () => stage.layout() });
// The keyboard shortcuts (?) and the first-time tips (js/help.js).
const help = createHelp({ settings, wakeBar: () => barState.moved() });

// The numbers on the card: only the owner's own typing, kept in this browser's storage on the Mac.
const statsEditor = createStatsEditor({ settings, onChange: (shown) => panels.setStats(shown) });
$('statsBtn').addEventListener('click', (e) => {
  // Closing the editor gives focus back to whatever had it. After a mouse click that must not be Edit,
  // or Space would open the editor again instead of talking. With the keyboard (detail 0) it must.
  if (e.detail > 0) e.currentTarget.blur();
  statsEditor.open();
});

$('talk').addEventListener('click', () => { voice?.mouth.prime(); controller?.toggleTalk(); });

$('voiceBtn').addEventListener('click', () => {
  settings.muted = !settings.muted;      // remembered after a restart (AC-10)
  ui.clearBanner('voice-out');
  ui.showVoiceChip();
  hudInfo.setServices({ muted: settings.muted });
  ui.refresh();
});

$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = $('input');
  voice?.mouth.prime();
  // If sending isn't possible (offline), the text stays in the box (errors.html 4).
  if (controller && controller.sendTyped(input.value)) {
    input.value = '';
    input.blur();   // so Space interrupts Jarvis straight away instead of typing a space (AC-6)
  }
});

// Keyboard (design-notes.md, Accessibility): Space talk/end/interrupt, Esc stop, C chat panel, / type,
// T B R M A , the pages, ? the shortcuts. They keep working while the side sheet is open.
const keys = createKeyHandler({
  doc: document,
  blocked: () => setup.visible || statsEditor.visible || !$('stopped').hidden,
  controller: () => controller,
  ui,
  prime: () => voice?.mouth.prime(),
  pages: { toggle: (name) => sideSheet.toggle(name) },
  help,
});
document.addEventListener('keydown', keys.keydown);
// Esc also stops a screen task (the conversation stops too, through keys.keydown).
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') screenUI.stop(); });
document.addEventListener('keyup', keys.keyup);

// ---------------------------------------------------------------- connection (AC-52) and "Jarvis has stopped"
let serverMisses = 0;
let wasOffline = false;
function showStopped(v) {
  if (v) statsEditor.close();                        // it would cover the message; its numbers are already saved
  $('hudRoot').inert = v;                            // nothing behind the message can be pressed or reopened
  $('stopped').hidden = !v;
}

async function checkConnection() {
  try {
    const h = await getHealth();
    serverMisses = 0;
    if (!$('stopped').hidden) { showStopped(false); location.reload(); return; }
    // Only the server's own check counts (it actually reaches Anthropic). Chrome's navigator.onLine
    // can stay false after the Mac wakes from sleep even when the internet works, which locked Jarvis
    // out; Chrome's online/offline events below still trigger an early re-check.
    const off = !h.online;
    if (off !== wasOffline) {
      wasOffline = off;
      hudInfo.setServices({ online: !off });
      ui.setOffline(off);
      controller?.setOffline(off);
      if (!off) ui.toast('Back online.');
    }
  } catch {
    // Two misses in a row: the Jarvis helper on the Mac isn't running.
    if (++serverMisses >= 2) { showStopped(true); controller?.setOffline(true); }
  }
}
setInterval(checkConnection, 5000);
// Get Claude ready before the owner speaks: when the window opens, comes back to the front, or the internet
// returns (after the Mac wakes). The server sends nothing when it is already ready.
brain.warm();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') brain.warm(); });
window.addEventListener('online', () => brain.warm());
window.addEventListener('online', checkConnection);
window.addEventListener('offline', checkConnection);

// ---------------------------------------------------------------- the drawing loop (the only one)
// If drawing averages more than this over 90 frames, the orb gets lighter (fewer particles).
const FRAME_BUDGET_MS = 9;
let last = performance.now(), orbLevel = 0, outLevel = 0, inLevel = 0, cost = 0, frames = 0, lightened = 0;

/** Levels rise fast and fall more slowly, so the light follows speech without flickering. */
const follow = (level, target, dt) => level + (target - level) * (1 - Math.exp(-dt * (target > level ? 22 : 7)));

function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now;
  if (document.hidden) return;                       // nothing to see: draw nothing
  const speaking = !!voice && !!controller && controller.state === 'speaking';
  // The orb follows Jarvis's real voice, never the microphone (AC-12). A muted reply gets a soft
  // movement of the orb with no sound (process-map.md, flow 2); the OUT trace only shows real sound.
  const out = speaking ? voice.mouth.level(now) : 0;
  const soft = speaking && settings.muted && !out ? 0.35 * Math.abs(Math.sin(now / 180)) : 0;
  outLevel = follow(outLevel, out, dt);
  orbLevel = follow(orbLevel, out || soft, dt);
  inLevel = follow(inLevel, voice && controller && controller.inConversation ? voice.mic.level() : 0, dt);
  const t0 = performance.now();
  engine.draw(dt, { orb: orbLevel, out: outLevel, inn: inLevel }, reduced());
  cost += performance.now() - t0;
  if (++frames >= 90) {
    if (cost / frames > FRAME_BUDGET_MS && lightened < 3) { engine.lighten(); lightened++; }
    cost = 0; frames = 0;
  }
}

panels.setStats(shownStats(loadStats(settings)), { countUp: true });
stage.layout({ instant: true });
panels.start();
requestAnimationFrame((now) => {
  $('hudRoot').classList.add('on');                  // fades in over 0.7 s
  panels.startCountUp();
  loop(now);
});
start();
