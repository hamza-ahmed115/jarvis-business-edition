// What the agents Jarvis makes up may do (docs/own-agents-plan.md, "What it must never do"). Enforced
// in code for every tool call, by the Agent SDK's PreToolUse hook (runs for every call, team members'
// included, even ones the SDK would approve by itself) and again by canUseTool. The prompt says the
// same things, but the prompt is not the guard: this file is.
//
//   Tools:    only those the job was given: reading its own folder always; web (WebSearch, WebFetch);
//             files (the owner's added files, copied as text into added-files/, read only); handed-on inputs (earlier
//             agents' results and files Jarvis named, copied into inputs/, read only); write (Write and Edit,
//             only inside its folder); commands (Bash in the SDK's sandbox, which must start; only "ls" and
//             "node <script>", run under Node's permission system, see checkAgentCommand). The lead
//             of a job with parts may also hand work to its own team members (Agent), who can't.
//   Files:    only inside the job's folder (symlinks resolved, names compared case-insensitively in one
//             Unicode form, no ".." or "~"); never secret files; added-files/ is read only. Reuses the
//             website agents' path helpers (server/sites/policy.js).
//   Web:      WebFetch only to public http/https addresses (net-guard.js); WebSearch only up to the
//             job's search limit. In a job that also has the owner's files or handed-on inputs (an earlier result can
//             hold the owner's file text), WebFetch only to addresses exactly as
//             they appeared in that job's own search results or in Jarvis's brief: otherwise a page's
//             "orders" could make an agent put the owner's file text in an address and send it to any website
//             (tester round 25, BUG-85). Redirects to another site come back to the agent and are judged
//             the same way.
//   Limits:   once a limit is nearly reached ("wrap up"), every tool is refused and the agents are told
//             to give their answer with what they have.

import path from 'node:path';
import { realOrParent, inside, hasSecretPart, fold, checkPattern } from '../sites/policy.js';
import { checkWebAddress } from './net-guard.js';
import { NODE_BIN } from '../sites/sandbox.js';
import { COMMAND_TOOL } from '../sites/command-tool.js';
import { isWindows, oddWindowsPath } from '../windows.js';

/** The tool kinds Jarvis's brain can give a job, and the SDK tools each one adds. */
export const TOOL_KINDS = {
  web: ['WebSearch', 'WebFetch'],
  files: [],                  // the copies are read with Read, Glob and Grep, like the rest of the folder
  write: ['Write', 'Edit'],
  commands: ['Bash'],
};
export const BASE_TOOLS = ['Read', 'Glob', 'Grep', 'TodoWrite'];
/** Never available to an agent, whatever the job (removed from its context, and refused below). */
export const NEVER_TOOLS = ['NotebookEdit', 'Agent(fork)', 'Monitor', 'Workflow', 'Skill', 'AskUserQuestion', 'CronCreate', 'CronDelete',
  'CronList', 'RemoteTrigger', 'PushNotification', 'ScheduleWakeup', 'EnterWorktree', 'ExitWorktree', 'mcp__*', ...(isWindows() ? ['PowerShell'] : [])];
/** The read-only folder holding text copies of the owner's added files. */
export const ADDED_FILES = 'added-files';
/** The read-only folder holding what Jarvis handed on to a job: earlier agents' results and added files it named. */
export const INPUTS = 'inputs';
/** Folders an agent may read but never change. */
export const READ_ONLY = [ADDED_FILES, INPUTS];

/** The SDK tools for a job (`tools`) and the ones removed from its context (`disallowedTools`). */
export function toolsFor(kinds, { lead = false } = {}) {
  const tools = [...BASE_TOOLS, ...[...kinds].flatMap((k) => TOOL_KINDS[k] || [])];
  if (lead) tools.push('Agent');
  const off = ['WebSearch', 'WebFetch', 'Write', 'Edit', 'Bash', 'Agent'].filter((t) => !tools.includes(t));
  return { tools, disallowedTools: [...off, ...NEVER_TOOLS] };
}

const OUTSIDE = 'Refused: only files inside your own work folder can be used.';

/**
 * Check one path an agent wants to use. `root` is the job folder's real path. { ok, rel } or { ok: false, reason }.
 * Names are compared in one form (NFC, lower case), as the Mac's disk does.
 */
export function checkAgentPath(root, raw, { write = false, platform = process.platform } = {}) {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\0')) return { ok: false, reason: 'Refused: no usable path.' };
  const s = raw.normalize('NFC');
  if (isWindows(platform) && oddWindowsPath(s, { root })) return { ok: false, reason: 'Refused: use a plain file name inside your work folder.' };
  if (s.startsWith('~')) return { ok: false, reason: OUTSIDE };
  if (s.split(/[\\/]+/).includes('..')) return { ok: false, reason: 'Refused: ".." isn\'t allowed in paths. Use paths inside your work folder.' };
  const abs = path.isAbsolute(s) ? path.normalize(s) : path.resolve(root, s);
  if (!inside(root, abs)) return { ok: false, reason: OUTSIDE };
  // Symlinks: where the path really leads (as named on disk) must still be inside the folder.
  const real = realOrParent(abs);
  if (!real || !inside(root, real)) return { ok: false, reason: 'Refused: that path leads outside your work folder.' };
  const rel = path.relative(root, abs).split(path.sep).join('/');
  const realRel = path.relative(root, real).split(path.sep).join('/');
  if (hasSecretPart(rel) || hasSecretPart(realRel)) return { ok: false, reason: 'Refused: secret files (.env, keys, passwords) are never read or changed.' };
  if (write) {
    if (rel === '' || realRel === '') return { ok: false, reason: 'Refused: give a file name inside your work folder.' };
    const ro = [rel, realRel].map((r) => fold(r.split('/')[0])).find((top) => READ_ONLY.includes(top));
    if (ro) return { ok: false, reason: `Refused: ${ro} holds copies Jarvis gave you and is read only. Write your own files elsewhere in your folder.` };
  }
  return { ok: true, rel };
}

// Commands. The SDK's sandbox keeps them in the job's folders with no internet, but on this Mac it still
// lets a program reach other apps through macOS's LaunchServices (found by tests/qa-agents-cli.test.js:
// "open" could start an app or a web page outside the sandbox). So agents may run only two things,
// written plainly: `ls`, and `node <a script in its folder>`, which Jarvis rewrites to run under Node's own
// permission system: no child programs, no worker threads, no internet, and files only in the job folder.
const SAFE_COMMAND = /^[A-Za-z0-9 ._/@:=+,-]+$/;   // no ; & | > < ` $ ( ) quotes globs ~ \ or line breaks
const LS_FLAGS = new Set(['-l', '-a', '-la', '-al', '-lh', '-R', '-1']);
const flags = process.allowedNodeEnvironmentFlags;
/** Node's permission switch on this Mac's Node (stable from Node 22; experimental in Node 20), or null. */
export const NODE_PERMISSION_FLAG = flags.has('--permission') ? '--permission' : flags.has('--experimental-permission') ? '--experimental-permission' : null;
export const NODE_PATH = path.join(NODE_BIN, 'node');
const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
export const COMMANDS_TEXT = '"ls" and "node <script file in your folder>" (write the script first), written plainly: no pipes, ";", quotes or "&&"';

/**
 * A Bash call: { ok: true, updatedInput } (the command Jarvis actually runs) or { ok: false, reason }.
 * `rewritten` remembers Jarvis's own rewrites, so the second check (canUseTool) accepts them as they are.
 * On Windows no shell runs it: { ok: true, list: [folders] } or { ok: true, node: [arguments] }, for runWindowsCommand.
 */
export function checkAgentCommand(input, root, rewritten = new Set(), platform = process.platform) {
  const windows = isWindows(platform);
  const cmd = String(input?.command ?? '').trim();
  if (input?.run_in_background) return { ok: false, reason: 'Refused: commands can\'t run in the background.' };
  if (input?.dangerouslyDisableSandbox) return { ok: false, reason: 'Refused: commands always run in the locked-down sandbox.' };
  if (rewritten.has(cmd)) return { ok: true, updatedInput: { ...input, command: cmd } };
  const refuse = { ok: false, reason: `Refused: you can only run ${COMMANDS_TEXT}. Use paths relative to your folder.` };
  if (!cmd || cmd.length > 500 || !SAFE_COMMAND.test(cmd) || /\.env/i.test(cmd)) return refuse;
  const [prog, ...rest] = cmd.split(/ +/);
  if (prog === 'ls') {
    const list = [];
    for (const a of rest) {
      if (LS_FLAGS.has(a)) continue;
      if (a.startsWith('-')) return refuse;
      const p = checkAgentPath(root, a, { platform });
      if (!p.ok) return p;
      list.push(p.rel);
    }
    if (windows) return { ok: true, list: list.length ? list : [''] };
    return { ok: true, updatedInput: { ...input, command: cmd } };
  }
  if (prog !== 'node' || !rest.length || rest.length > 11 || !NODE_PERMISSION_FLAG) return refuse;
  const [script, ...args] = rest;
  if (script.startsWith('-') || !/\.(c|m)?js$/i.test(script)) return refuse;
  const p = checkAgentPath(root, script, { platform });
  if (!p.ok) return p;
  // "./--title=x.js" becomes "--title=x.js", which node would take as an option of its own, and the next words too.
  if (p.rel.startsWith('-')) return refuse;
  for (const a of args) if (a.includes('/')) { const ap = checkAgentPath(root, a, { platform }); if (!ap.ok) return ap; }
  if (windows) return { ok: true, node: [NODE_PERMISSION_FLAG, `--allow-fs-read=${root}`, `--allow-fs-write=${root}`, '--', p.rel, ...args] };
  const run = [q(NODE_PATH), NODE_PERMISSION_FLAG, `--allow-fs-read=${q(root)}`, `--allow-fs-write=${q(root)}`, q(p.rel), ...args.map(q)].join(' ');
  rewritten.add(run);
  return { ok: true, updatedInput: { ...input, command: run } };
}

// ---------------------------------------------------------------- web addresses a files job may fetch

/** An address as compared for that rule: the standard form (so "https://a.com" = "https://a.com/"), without
 * the "#part", which is never sent. Any other change, a query string included, makes it a different address. */
export function webKey(raw) {
  try { const u = new URL(String(raw)); u.hash = ''; return u.href; } catch { return null; }
}

/** The web addresses written in a piece of text (Jarvis's brief), without trailing punctuation. */
export function addressesIn(text) {
  return [...String(text || '').matchAll(/https?:\/\/[^\s<>"'`\]\[(){}|\\^]+/gi)].map((m) => m[0].replace(/[.,;:!?]+$/, ''));
}

/** The result addresses in a WebSearch tool response ({ results: [{ content: [{ url }] } | text] }). */
export function searchResultAddresses(response) {
  const out = [];
  for (const r of Array.isArray(response?.results) ? response.results : []) {
    for (const hit of Array.isArray(r?.content) ? r.content : []) if (typeof hit?.url === 'string') out.push(hit.url);
  }
  return out;
}

/** Adds addresses to a job's set of fetchable ones (see webKey). */
export function rememberAddresses(set, list) {
  for (const a of list) { const k = webKey(a); if (k) set.add(k); }
}

const FILES_FETCH_REFUSAL = 'Refused: in a job with the owner\'s files or earlier results, you can only open web pages exactly as they appeared in your own web search results or in your brief (no changes to the address). Search first, then open a result.';

/**
 * Judge one tool call. `ctx`: { root, kinds: Set of tool kinds, parts: team member names (empty for a
 * one-piece job), searches(): searches so far, maxSearches, wrapUp(): null or why the job must wrap up,
 * lookup: DNS stand-in for tests, rewritten: a Set for checkAgentCommand, webSeen: a Set of webKey()s a
 * job with the owner's files may fetch (its search results and the brief's addresses), hasInputs: the job was handed
 * earlier results or files in inputs/ (the same web rule as the owner's files) }. `from`: the hook's input (agent_id is set for team members' calls).
 * Resolves { ok: true } or { ok: false, reason }.
 */
export async function judgeAgentCall(toolName, input = {}, ctx, from = {}) {
  const i = input && typeof input === 'object' ? input : {};
  const { root, kinds, parts = [] } = ctx;
  const why = ctx.wrapUp?.();
  if (why) {
    return { ok: false, reason: `Refused: ${why}. Don't use any more tools: give your final answer now with what you have${parts.length && !from.agent_id ? ', starting with SUMMARY:' : ''}.` };
  }
  const has = (k) => kinds.has(k);
  const notGiven = { ok: false, reason: `Refused: ${String(toolName).slice(0, 60)} isn't one of the tools Jarvis gave you for this job.` };
  switch (toolName) {
    case 'Read': return checkAgentPath(root, i.file_path);
    case 'Write': case 'Edit': return has('write') ? checkAgentPath(root, i.file_path, { write: true }) : notGiven;
    case 'Glob': case 'Grep': {
      const p = i.path ? checkAgentPath(root, i.path) : { ok: true };
      if (!p.ok) return p;
      const pat = checkPattern(toolName === 'Glob' ? i.pattern : i.glob);
      return pat.ok ? pat : { ok: false, reason: 'Refused: search patterns must stay inside your work folder (no "/", "~" or "..").' };
    }
    case 'WebSearch': {
      if (!has('web')) return notGiven;
      if (ctx.searches() >= ctx.maxSearches) return { ok: false, reason: `Refused: this job's ${ctx.maxSearches} web searches are used up. Use what you have found, or read pages you already know about.` };
      return { ok: true };
    }
    case 'WebFetch': {
      if (!has('web')) return notGiven;
      // The owner's files and the web in one job: only addresses the agent didn't make up (BUG-85).
      if ((has('files') || ctx.hasInputs) && !ctx.webSeen?.has(webKey(i.url))) return { ok: false, reason: FILES_FETCH_REFUSAL };
      return checkWebAddress(i.url, ctx.lookup ? { lookup: ctx.lookup } : {});
    }
    // On Windows agents have no shell: Jarvis's own command tool instead, under the same rules.
    case 'Bash': return has('commands') && !isWindows(ctx.platform) ? checkAgentCommand(i, root, ctx.rewritten) : notGiven;
    case COMMAND_TOOL: {
      if (!has('commands') || !isWindows(ctx.platform)) return notGiven;
      const v = checkAgentCommand({ command: i.command }, root, undefined, ctx.platform);
      return v.ok ? { ok: true } : v;
    }
    case 'Agent': case 'Task': {
      // One level only: team members never start agents of their own, and one-piece jobs have no team.
      if (from.agent_id || !parts.length) return { ok: false, reason: 'Refused: agents can\'t start other agents.' };
      if (!parts.includes(i.subagent_type)) return { ok: false, reason: `Refused: only your own team can be asked: ${parts.join(', ')}.` };
      if (i.isolation || i.run_in_background !== false) return { ok: false, reason: 'Refused: start team members with run_in_background: false, one at a time, in this folder.' };
      if (i.model != null) return { ok: false, reason: 'Refused: team members\' models are set by Jarvis. Leave out "model".' };
      return { ok: true };
    }
    case 'TodoWrite': return { ok: true };
    default: return notGiven;
  }
}
