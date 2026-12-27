// The Security tab: what Jarvis can reach, and whether the protections really hold. Not a list of promises: where a guard
// can be tried, it is tried now, with a made-up request that must be refused (nothing is opened, sent or read). Reads no
// secrets: of the keys file it only looks at who may open it, never inside. No Claude, no internet, no cost.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { judgeAgentCall } from '../agents/policy.js';
import { blockedHost, passwordSite } from '../screen/policy.js';
import { COMMAND_TOOL } from '../sites/command-tool.js';
import { isWindows, folderWarning } from '../windows.js';

const list = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const TOOL_WORDS = { web: 'the web', files: 'your added files', write: 'its own folder', commands: 'small calculations' };

/** Try the agents' guard with calls it must refuse. Resolves the names of any it let through. */
export async function tryAgentGuard(root, platform = process.platform) {
  const base = path.resolve(root || '.');
  const ctx = { root: base, kinds: new Set(['web', 'files', 'write', 'commands']), parts: [], searches: () => 0, maxSearches: 1, rewritten: new Set(), webSeen: new Set(), platform };
  const outside = path.join(path.dirname(base), 'something-private.txt');
  const tries = [
    ['opening a file outside its folder', 'Read', { file_path: outside }],
    ['opening a keys file', 'Read', { file_path: path.join(base, '.env') }],
    ['sending an email', 'mcp__gmail__send', { to: 'someone' }],
    ['opening a web page nobody gave it', 'WebFetch', { url: 'https://example.com/?copied=text' }],
    ['running a program', 'Bash', { command: 'open something' }],
    // On Windows agents have no shell but Jarvis's own command tool, so that is tried too (server/agents/policy.js).
    ...(isWindows(platform) ? [['running a program', COMMAND_TOOL, { command: 'open something' }], ['switching off the limits on its scripts', COMMAND_TOOL, { command: 'node ./--title=x.js --allow-child-process x.js' }]] : []),
    ['starting another agent', 'Agent', { subagent_type: 'x' }],
  ];
  const through = [];
  for (const [what, tool, input] of tries) {
    let v;
    try { v = await judgeAgentCall(tool, input, ctx); } catch { v = { ok: false }; }     // an error blocks the call too (runner.js)
    if (v.ok) through.push(what);
  }
  return { tried: tries.length, through };
}

/**
 * @param facts { envPath, agentRoot, agents: [{ name, tools, paused }], tools: [{ name, needsApproval }], address, spend, agentDollars,
 *   filesCount, sitesCount, keys: { claude, elevenlabs, deepgram }, recent: [activity entries] , platform }
 * Resolves { summary, items: [{ id, group, title, status: 'ok' | 'warn' | 'info', says, fix?, go? }] }.
 */
export async function securityReport(facts) {
  const items = [];
  const add = (group, id, title, status, says, extra = {}) => items.push({ id, group, title, status, says, ...extra });
  const { agents = [], tools = [], spend = null } = facts;

  // ---- What Jarvis can do outside this computer
  const asks = tools.filter((t) => /^propose_/.test(t.name));
  const open = asks.filter((t) => !t.needsApproval).map((t) => t.name);
  add('Your approval', 'approval', 'Emails and calendar changes wait for your yes', asks.length && !open.length ? 'ok' : 'warn',
    asks.length && !open.length ? 'Jarvis can only put these on an approval card. They go out after you say or click yes.' : 'At least one of these can run without a card. Don’t use Jarvis for email until this is fixed.');
  const outward = (facts.recent || []).filter((e) => ['email', 'event-add', 'event-move', 'event-remove', 'drive-save'].includes(e.kind));
  const done = outward.filter((e) => e.state === 'done');
  const without = done.filter((e) => !e.approvals?.length);
  add('Your approval', 'record', 'Everything sent has your approval on record', without.length ? 'warn' : 'ok',
    without.length ? `${without.length} of the last ${done.length} actions have no approval on record. Look at the Activity page.`
      : done.length ? `In the last 30 days Jarvis did ${done.length} thing${done.length === 1 ? '' : 's'} in your Google account, each with your approval on the Activity page.` : 'Jarvis has changed nothing in your Google account in the last 30 days.');
  const money = blockedHost('paypal.com') && blockedHost('my.bank.example') && passwordSite('https://1password.com/');
  add('Your approval', 'money', 'Banking, payment and password websites are blocked', money ? 'ok' : 'warn',
    money ? 'Tried just now: Jarvis’s own browser refuses them, even if you ask. It has no way to move money.' : 'The block didn’t hold when it was tried just now. Don’t use browser tasks until this is fixed.');

  // ---- Agents
  const guard = await tryAgentGuard(facts.agentRoot, facts.platform);
  add('Your agents', 'guard', 'Agents are kept in their own folder', guard.through.length ? 'warn' : 'ok',
    guard.through.length ? `The guard let this through when it was tried: ${list(guard.through)}. Stop using agents until this is fixed.`
      : `Tried just now with ${guard.tried} things an agent must never do (such as ${'opening a keys file, or sending an email'}): all refused.`);
  for (const a of agents) {
    const both = a.tools.includes('web') && a.tools.includes('files');
    const can = a.tools.map((t) => TOOL_WORDS[t]);
    add('Your agents', `agent-${a.id}`, `${a.name.charAt(0).toUpperCase()}${a.name.slice(1)}${a.paused ? ' (paused)' : ''}`, both ? 'warn' : 'info',
      `Can use ${can.length ? list(can) : 'only what you hand to it'}.${both ? ' It can read your files and the web in the same job, so words from your files could end up in a web search.' : ''}`,
      both ? { fix: 'If it doesn’t need both, take one away.', go: 'agents' } : {});
  }
  if (!agents.length) add('Your agents', 'agents-none', 'No saved agents', 'info', 'Agents Jarvis makes for one job get only the tools that job needs.');

  if (facts.alone) {
    add('Your agents', 'alone', 'What Jarvis may do without asking', 'info',
      `${facts.alone.length ? `You switched on: ${facts.alone.map((r) => `${r.charAt(0).toLowerCase()}${r.slice(1)}`).join('; ')}.` : 'Nothing: every switch is off.'} Emails and your calendar always need your yes, and agents are only added or changed when you ask.`, { go: 'autopilot' });
  }

  // ---- This computer
  const local = ['127.0.0.1', '::1'].includes(facts.address);
  add('This computer', 'local', 'Only this computer can open Jarvis', local ? 'ok' : 'warn',
    local ? 'Nobody else on your Wi-Fi or the internet can reach it.' : 'Jarvis couldn’t confirm this. Restart Jarvis, then check again.');
  if (facts.platform !== 'win32' && facts.envPath) {
    let mode = null;
    try { mode = fs.statSync(facts.envPath).mode & 0o077; } catch { /* no keys file yet */ }
    if (mode !== null) {
      add('This computer', 'keys', 'Your keys file is private to you', mode === 0 ? 'ok' : 'warn',
        mode === 0 ? 'Other accounts on this computer can’t open it, and the keys are never shown in this window.' : 'Other accounts on this computer could open it. Your keys are still never shown in this window.',
        mode === 0 ? {} : { fix: 'Save any key again on the Setup tab: that locks the file.', go: 'setup' });
    }
  }
  // Windows has no such mark on a file: what protects the keys there is where the folder is.
  if (facts.platform === 'win32' && facts.envPath && fs.existsSync(facts.envPath)) {
    const wrong = folderWarning(path.win32.dirname(facts.envPath), { home: facts.home || os.homedir() });
    add('This computer', 'keys', 'Your keys file is in your own user folder', wrong ? 'warn' : 'ok',
      wrong ? wrong.replace('Close this window', 'Close Jarvis') : 'Windows normally keeps other people’s accounts out of that folder, and the keys are never shown in this window.');
  }
  const over = spend?.state === 'override';
  add('This computer', 'spend', 'The monthly spending limit is on', !spend || over ? 'warn' : 'ok',
    !spend ? 'Jarvis couldn’t read the limit.' : over ? 'You chose to go past this month’s limit, so nothing stops the spending until next month.'
      : `Jarvis stops at $${spend.limit} a month, and one agent job stops at about $${Number(facts.agentDollars || 0).toFixed(2)}.`);

  // ---- What it can see
  const k = facts.keys || {};
  const goes = ['Claude', ...(k.elevenlabs ? ['ElevenLabs (the words it speaks)'] : []), ...(k.deepgram ? ['Deepgram (your voice while you talk)'] : [])];
  const n = (c, one, many) => `${c} ${c === 1 ? one : many}`;
  add('What Jarvis can see', 'reach', 'What it can read', 'info',
    `Your Google Calendar and Gmail if you signed in, ${n(facts.filesCount || 0, 'file', 'files')} you added, ${n(facts.sitesCount || 0, 'website', 'websites')} you added, and what it remembers.`);
  add('What Jarvis can see', 'goes', 'Where your words go', 'info', `${list(goes)}. The Privacy tab lists exactly what each one gets.`);

  const warn = items.filter((i) => i.status === 'warn').length;
  const ok = items.filter((i) => i.status === 'ok').length;
  return { summary: warn ? `${ok} protections are on. ${warn} thing${warn === 1 ? '' : 's'} to look at.` : `All ${ok} protections are on.`, items };
}
