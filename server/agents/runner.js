// Runs one of Jarvis's own agent jobs with the Claude Agent SDK, built on the website agents' runner
// (server/sites/runner.js: its sandbox, environment, run folders and message loop, which counts each
// model call's cost once per message id as it happens, so a stopped job's use still counts).
//
// Locked down in code, as for website jobs:
//   - every tool call goes through server/agents/policy.js twice: a PreToolUse hook (runs for every call,
//     team members' included; a hook error blocks the call) and canUseTool;
//   - only the job's tools exist (`tools`), everything else is removed (`disallowedTools`);
//   - none of the owner's own Claude Code settings, CLAUDE.md files, hooks, plugins or MCP servers load
//     (settingSources: [], strictMcpConfig, a fresh config folder per job, auto memory off);
//   - commands (only when the job has them) run in the SDK's sandbox, which must start: writes only in the
//     job's folders, nothing in the home folder or temp folders readable but those and Node, network only
//     to the npm registry, and the Claude key scrubbed from commands. Only "ls" and "node <script>" are
//     allowed, and node runs under its own permission system (policy.js checkAgentCommand), because the
//     SDK's sandbox still lets programs reach other apps through LaunchServices;
//   - one level: only a job with parts has a lead with the Agent tool; its team members can't start agents
//     (no Agent tool, CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1, and the policy refuses it);
//   - web searches are counted after each WebSearch call (PostToolUse: the SDK reports searchCount), and
//     WebSearch/WebFetch's own model calls, which don't show in the message stream, are estimated there too.
// The SDK's `query` is passed in, so tests use a pretend one and never call Claude.

import fs from 'node:fs';
import path from 'node:path';
import { sdkSandbox, sdkEnv, makeRunFolders, consumeQuery } from '../sites/runner.js';
import { realish } from '../sites/sandbox.js';
import { createRunner } from '../sites/exec.js';
import { tailOf } from '../sites/agent-commands.js';
import { commandServer, withCommandTool, withoutShells, shellsOff } from '../sites/command-tool.js';
import { isWindows } from '../windows.js';
import { judgeAgentCall, checkAgentCommand, COMMANDS_TEXT, toolsFor, rememberAddresses, addressesIn, searchResultAddresses } from './policy.js';
import { rulesText, soloPrompt, leadPrompt, memberPrompt } from './prompts.js';
import { AGENT_WORKER_MODEL, AGENT_LEAD_MODEL } from './limits.js';

export const SOLO_MAX_TURNS = 40;
export const LEAD_MAX_TURNS = 40;
export const MEMBER_MAX_TURNS = 25;
// Haiku 5.5 costs five times as much per call once a prompt passes 100k tokens (server/prices.js);
// 100k is the lowest compaction point the SDK accepts (see server/sites/runner.js).
export const MEMBER_COMPACT_AT = 100_000;

/**
 * The SDK options for one job. Exported so the tests can check every lock.
 * @param root    the job's folder (the agents' cwd; what the owner opens afterwards), its real path
 * @param runDir  the SDK's own folder for this job (config, home, temp, npm cache), deleted afterwards
 * @param commands  Windows only: Jarvis's own command tool, instead of Bash (sites/command-tool.js)
 * @param job     { role, title, brief, parts: [{ key, name, brief }], kinds: Set, format, inputNames }
 */
export function agentJobOptions({ root, runDir, job, maxSearches, maxBudgetUsd, apiKey, abortController, guard, canUseTool, counter, home = process.env.HOME || '', privateExtra = [], commands = null }) {
  const lead = job.parts.length > 0;
  const rules = rulesText({ kinds: job.kinds, maxSearches, hasInputs: !!job.inputNames?.length, format: job.format });
  const mine = toolsFor(job.kinds, { lead });
  const theirs = toolsFor(job.kinds);
  const agents = lead ? Object.fromEntries(job.parts.map((p) => [p.key, {
    description: p.name,
    prompt: memberPrompt(job, p, rules),
    tools: commands ? withCommandTool(theirs.tools) : theirs.tools,
    disallowedTools: commands ? shellsOff(theirs.disallowedTools) : theirs.disallowedTools,
    model: AGENT_WORKER_MODEL,                // a full model id, so no alias can drift
    maxTurns: MEMBER_MAX_TURNS,
    autoCompactWindow: MEMBER_COMPACT_AT,
    background: false,
    omitClaudeMd: true,
  }])) : undefined;
  return {
    cwd: root,
    model: lead ? AGENT_LEAD_MODEL : AGENT_WORKER_MODEL,
    systemPrompt: lead ? leadPrompt(job, rules) : soloPrompt(job, rules),
    ...(agents ? { agents } : {}),
    tools: commands ? withoutShells(mine.tools) : mine.tools,
    disallowedTools: commands ? shellsOff(mine.disallowedTools) : mine.disallowedTools,
    allowedTools: [],                         // nothing pre-approved: every call that needs approval reaches canUseTool
    permissionMode: 'default',
    canUseTool,
    hooks: {
      PreToolUse: [{ hooks: [guard], onFailure: 'block' }],
      PostToolUse: [{ hooks: [counter] }],
    },
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: commands ? { jarvis: commands } : {},
    plugins: [],
    persistSession: false,
    maxTurns: lead ? LEAD_MAX_TURNS : SOLO_MAX_TURNS,
    maxBudgetUsd,
    abortController,
    // Commands only run in the sandbox (as the website team's do); a job without them has no Bash at all.
    // On Windows Jarvis runs them itself, in its own locked-down space.
    ...(job.kinds.has('commands') && !commands ? {
      sandbox: sdkSandbox({
        write: [path.join(runDir, 'npm-cache'), path.join(runDir, 'tmp')],
        read: [root, realish(root), runDir, realish(runDir)], home, privateExtra,
      }),
    } : {}),
    env: sdkEnv({ runDir, apiKey, app: 'jarvis-agents/1.0' }),
  };
}

const WINDOWS_COMMAND_MS = 5 * 60_000;

/**
 * Windows: one command of an agent, judged (policy.js) and then run by Jarvis: `ls` by reading the folder here, `node <script>`
 * in the locked-down space, where it may write only this job's folder. Resolves { output, code }; never throws.
 */
export async function runWindowsCommand(command, { root, signal = null, platform = process.platform, run = createRunner({ roots: [root] }) }) {
  const v = checkAgentCommand({ command }, root, undefined, platform);
  if (!v.ok) return { output: v.reason, code: 1 };
  if (v.list) {
    try {
      const lines = v.list.flatMap((rel) => {
        const at = path.join(root, rel);
        if (!fs.statSync(at).isDirectory()) return [`${fs.statSync(at).size}\t${rel}`];
        return [...(v.list.length > 1 ? [`${rel || '.'}:`] : []), ...fs.readdirSync(at, { withFileTypes: true }).map((e) => (e.isDirectory() ? `folder\t${e.name}/` : `${e.isFile() ? fs.statSync(path.join(at, e.name)).size : 'link'}\t${e.name}`))];
      });
      return { output: tailOf(lines.join('\n')), code: 0 };
    } catch (err) { return { output: `ls: ${err.code === 'ENOENT' ? 'no such file or folder' : 'it can\'t be read'}`, code: 1 }; }
  }
  let r;
  try { r = await run('node', v.node, { cwd: root, timeoutMs: WINDOWS_COMMAND_MS, signal }); } catch { r = { code: 1, stdout: '', stderr: '', error: 'error' }; }
  if (r.error === 'SANDBOX') return { output: 'Refused: Jarvis\'s locked-down space isn\'t available, so no command can run.', code: 1 };
  const output = `${r.stdout || ''}${r.stderr ? `\n${r.stderr}` : ''}${r.killed ? '\n(stopped: it ran too long, or the job was stopped)' : ''}`.trim();
  return { output: tailOf(output), code: r.code };
}

export const MAX_REFUSALS_KEPT = 20;

/** What a refused call wanted (a path or an address), for Jarvis's fix step only: kept in memory, never logged. */
function refusalTarget(name, input) {
  const i = input && typeof input === 'object' ? input : {};
  if (name === 'Read' || name === 'Write' || name === 'Edit') return String(i.file_path ?? '');
  if (name === 'Glob' || name === 'Grep') return String(i.path ?? i.pattern ?? '');
  if (name === 'WebFetch') return String(i.url ?? '');
  return '';
}

/**
 * Run one job (one try: Jarvis may run it once more with `fixNote`, see jobs.js). Resolves { subtype, dollars,
 * text, lastText, isError, refused, refusals: [{ tool, target }], error? }; never throws for a failed run. Callbacks, as things happen: onUsage(model, usage, { worker }) for every model call,
 * onSearch(n, model) after each WebSearch call, onFetch(bytes, model) after each WebFetch call.
 * `wrapUp()` returns why the agents must finish now (or null); `searches()` the count so far.
 */
export async function runAgentJob({
  query, root, runDir, job, maxSearches, maxBudgetUsd, apiKey, signal, lookup = null, wrapUp = () => null, searches = () => 0,
  onUsage = () => {}, onSearch = () => {}, onFetch = () => {}, logs = null, home, fixNote = '', platform = process.platform, runCommand = null,
}) {
  makeRunFolders(runDir);
  // Addresses a job with the owner's files may fetch: those in Jarvis's brief now, each search's results as they come.
  const webSeen = new Set();
  rememberAddresses(webSeen, addressesIn(job.brief));
  const ctx = {
    root, kinds: job.kinds, parts: job.parts.map((p) => p.key), searches, maxSearches, wrapUp, lookup, rewritten: new Set(), webSeen,
    hasInputs: !!job.inputNames?.length, platform,
  };
  let refused = 0;
  const refusals = [];
  const judge = async (name, input, from) => {
    let v;
    try { v = await judgeAgentCall(name, input, ctx, from); } catch { v = { ok: false, reason: 'Refused.' }; }
    if (!v.ok) {
      refused += 1;
      const target = refusalTarget(name, input);
      // The hook and canUseTool may both judge the same call: keep it once.
      if (refusals.length < MAX_REFUSALS_KEPT && !refusals.some((r) => r.tool === name && r.target === target)) refusals.push({ tool: String(name), target });
    }
    return v;
  };
  const guard = async (input) => {
    const v = await judge(input?.tool_name, input?.tool_input, input || {});
    // A command is run as Jarvis rewrote it (node under its permission system); everything else as asked,
    // still going on to canUseTool.
    if (v.ok && v.updatedInput) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: v.updatedInput } };
    if (v.ok) return {};
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: v.reason } };
  };
  const canUseTool = async (name, input, opts = {}) => {
    const v = await judge(name, input, { agent_id: opts.agentID || opts.agent_id });
    return v.ok ? { behavior: 'allow', updatedInput: v.updatedInput || input } : { behavior: 'deny', message: v.reason };
  };
  const counter = async (input) => {
    try {
      if (input?.tool_name === 'WebSearch') {
        rememberAddresses(webSeen, searchResultAddresses(input.tool_response));
        const n = Number(input.tool_response?.searchCount);
        onSearch(Number.isFinite(n) && n > 0 ? Math.min(n, 50) : 1, input.model);
      } else if (input?.tool_name === 'WebFetch') {
        onFetch(Math.max(0, Number(input.tool_response?.bytes) || 0), input.model);
      }
    } catch { /* counting never stops the run */ }
    return {};
  };
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
  const commands = isWindows(platform) && job.kinds.has('commands') ? await commandServer({
    allowed: COMMANDS_TEXT,
    execute: (command) => runWindowsCommand(command, { root, signal: abortController.signal, platform, ...(runCommand ? { run: runCommand } : {}) }),
  }) : null;
  const options = agentJobOptions({ root, runDir, job, maxSearches, maxBudgetUsd, apiKey, abortController, guard, canUseTool, counter, home, commands });
  let out;
  try {
    out = await consumeQuery({
      query, prompt: `The owner's brief for this job:\n${job.brief}${fixNote ? `\n\nJarvis's note for this try: ${fixNote}` : ''}`, options, abortController,
      model: options.model, onUsage, logs, area: 'agents',
    });
  } finally {
    signal?.removeEventListener?.('abort', onAbort);
  }
  out.refused = refused;
  out.refusals = refusals;
  return out;
}
