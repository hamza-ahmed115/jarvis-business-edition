// Runs a website job's team with Anthropic's Claude Agent SDK (@anthropic-ai/claude-agent-sdk, the
// engine behind Claude Code; built to its docs at code.claude.com/docs/en/agent-sdk: TypeScript
// reference, permissions, hooks, subagents, sandbox settings).
//
// Locked down in code, not just in the prompt:
//   - every tool call goes through server/sites/policy.js twice: a PreToolUse hook (runs for every call,
//     subagents' included, even calls the SDK would approve by itself; a hook error blocks the call) and
//     canUseTool (for calls that need approval);
//   - only the job's tools exist (`tools`); web, MCP and other tools are removed (`disallowedTools`);
//   - none of the owner's own Claude Code settings, CLAUDE.md files, hooks, plugins or MCP servers load
//     (settingSources: [], strictMcpConfig, a fresh config folder per job, auto memory off);
//   - the agents' commands never run in the SDK: the PreToolUse hook runs each allowed one in Jarvis's own
//     macOS sandbox (agent-commands.js -> exec.js -> sandbox.js: writes only in the work copy, its npm cache
//     and temp folder, no home folder, no .env, no keys, no other apps or local ports, network only through
//     Jarvis's npm gate), then lets the SDK run only `cat` of the saved output. The SDK's own sandbox is off
//     for website jobs (it let programs reach other apps through LaunchServices, tester round 25);
//   - the SDK's process gets the Claude key and nothing else secret (CLAUDE_CODE_SUBPROCESS_ENV_SCRUB too);
//   - Claude use is reported as it goes (onUsage), so a stopped run's use is still counted;
//   - the cost limit (maxBudgetUsd), subagents can't make subagents, nothing saved as a session.
// The SDK's `query` is passed in, so tests use a pretend one and never call Claude.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { judgeToolCall, JOB_TOOLS, BANNED_TOOLS, ALLOWED_COMMANDS_TEXT } from './policy.js';
import { ROLES, leadPrompt, memberPrompt, memberModel } from './team.js';
import { SITE_WORKER_MODEL } from './limits.js';
import { cleanEnv, createRunner } from './exec.js';
import { createAgentCommands } from './agent-commands.js';
import { NODE_PREFIX, realish } from './sandbox.js';
import { isWindows, windowsJobEnv } from '../windows.js';
import { COMMAND_TOOL, commandServer, withCommandTool, withoutShells, shellsOff } from './command-tool.js';

export const LEAD_MAX_TURNS = 80;
// Members get small pieces, so few turns each, and their conversation is compacted at 100k tokens:
// a Haiku 5.5 call whose prompt is over 100k tokens costs five times as much (server/prices.js).
// 100k is the lowest the SDK accepts: with a lower value it silently drops the whole agent
// ("Agent type not found", found by tests/qa-sites-cli.test.js), and the lead would do all the work.
export const MEMBER_MAX_TURNS = 25;
export const MEMBER_COMPACT_AT = 100_000;
// Longer than the longest command (an install, 10 minutes), which ends itself first.
export const HOOK_SECONDS = 15 * 60;

/** Load the real SDK only when a real job runs (it starts a separate program). */
export async function loadSdkQuery() {
  const sdk = await import('@anthropic-ai/claude-agent-sdk');
  return sdk.query;
}

/**
 * Folders the sandbox must never let a command read: the whole home folder (Desktop, Documents,
 * Downloads, keys, Jarvis's own folder with its .env), the temp folders and external drives. The job
 * folder and Node's own install are opened again (allowRead).
 */
export function privateFolders(home, extra = []) {
  const tmp = [os.tmpdir(), '/tmp', '/private/tmp', '/private/var/folders'].map(realish);
  return [...new Set([home, realish(home), '/Volumes', ...tmp, ...extra].filter(Boolean))];
}

/**
 * The SDK sandbox for the commands of Jarvis's own agents (server/agents/; website jobs use Jarvis's own sandbox):
 * it must start (no sandbox, no job), writes only in the cwd and `write`, nothing in the home folder or
 * the temp folders readable but `read` and Node, network only to the npm registry, and the Claude key
 * never reaches a command.
 */
export function sdkSandbox({ write = [], read = [], home = process.env.HOME || '', privateExtra = [] } = {}) {
  return {
    enabled: true,
    failIfUnavailable: true,                // no sandbox, no job: commands never run without it
    autoAllowBashIfSandboxed: false,
    allowUnsandboxedCommands: false,
    // No local binding: with it, commands could also connect to any 127.0.0.1 port, Jarvis's own API included (tester round 25).
    network: { allowLocalBinding: false, allowedDomains: ['registry.npmjs.org'] },
    filesystem: { allowWrite: write, denyRead: privateFolders(home, privateExtra), allowRead: [...read, NODE_PREFIX] },
    credentials: { preset: 'standard', envVars: [{ name: 'ANTHROPIC_API_KEY', mode: 'deny' }] },
  };
}

/**
 * The SDK process's environment, shared by website jobs and Jarvis's own agents: the Claude key and
 * nothing else secret, a home, temp and config folder of the job's own, one level of agents, no memory.
 */
export function sdkEnv({ runDir, apiKey, app, extra = {}, platform = process.platform }) {
  const tmp = path.join(runDir, 'tmp');
  return cleanEnv({
    ANTHROPIC_API_KEY: apiKey,
    CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',  // the agents' commands don't inherit the key
    HOME: path.join(runDir, 'home'),        // not the owner's home folder
    TMPDIR: tmp,
    CLAUDE_CODE_TMPDIR: tmp,                // the SDK's own temp files too, so /tmp can stay unreadable to commands
    CLAUDE_CONFIG_DIR: path.join(runDir, 'claude-config'),
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS: '1',
    CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH: '1',
    CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS: '3',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    CLAUDE_AGENT_SDK_CLIENT_APP: app,
    npm_config_cache: path.join(runDir, 'npm-cache'),
    ...(isWindows(platform) ? windowsJobEnv(runDir) : {}),
    ...extra,
  });
}

/** The folders the SDK process needs in a job's run folder (made before it starts). */
export function makeRunFolders(runDir) {
  for (const d of ['npm-cache', 'tmp', 'claude-config', 'home']) fs.mkdirSync(path.join(runDir, d), { recursive: true, mode: 0o700 });
}

/**
 * The SDK options for one job. Exported so the tests can check every lock.
 * @param root    the work copy's real path (the agents' cwd)
 * @param jobDir  the job's folder (holds the work copy, a fresh Claude config folder, npm cache, temp files)
 * @param commands  Windows only: Jarvis's own command tool, instead of Bash (command-tool.js)
 */
export function agentOptions({ root, jobDir, team, model, workerModel = SITE_WORKER_MODEL, maxBudgetUsd, apiKey, abortController, guard, canUseTool, commands = null }) {
  const roles = team.map((t) => t.role);
  const agents = Object.fromEntries(team.map((t) => [t.role, {
    description: ROLES[t.role].does,
    prompt: memberPrompt(t.role, t.brief),
    tools: commands ? withCommandTool(ROLES[t.role].tools) : ROLES[t.role].tools,
    disallowedTools: commands ? shellsOff(BANNED_TOOLS) : BANNED_TOOLS,
    model: memberModel(t, { lead: model, worker: workerModel }),   // a full model id, so no alias can drift
    maxTurns: MEMBER_MAX_TURNS,
    autoCompactWindow: MEMBER_COMPACT_AT,
    background: false,
    omitClaudeMd: true,
  }]));
  try { fs.mkdirSync(path.join(jobDir, 'home'), { recursive: true, mode: 0o700 }); } catch { /* made by runAgents */ }
  return {
    cwd: root,
    model,
    systemPrompt: leadPrompt(team),
    agents,
    tools: commands ? withoutShells(JOB_TOOLS) : JOB_TOOLS,
    disallowedTools: commands ? shellsOff(BANNED_TOOLS) : BANNED_TOOLS,
    allowedTools: [],                         // nothing pre-approved: every call that needs approval reaches canUseTool
    permissionMode: 'default',
    canUseTool,
    // The hook also runs the agents' commands (in Jarvis's sandbox), so it may take as long as an install.
    hooks: { PreToolUse: [{ hooks: [guard], onFailure: 'block', timeout: HOOK_SECONDS }] },
    settingSources: [],
    strictMcpConfig: true,
    mcpServers: commands ? { jarvis: commands } : {},
    plugins: [],
    persistSession: false,
    maxTurns: LEAD_MAX_TURNS,
    maxBudgetUsd,
    abortController,
    // Off: commands run in Jarvis's own sandbox instead (see the top of this file). The SDK only runs `cat`.
    sandbox: { enabled: false },
    env: sdkEnv({ runDir: jobDir, apiKey, app: 'jarvis-website-jobs/1.0' }),
    _roles: roles,
  };
}

/**
 * Drive one SDK run to its end, shared by website jobs and Jarvis's own agents. Stop (the abort
 * controller) ends the wait at once, even if the SDK is slow to notice. Each model call's usage is
 * reported once per message id as it happens (`onUsage(model, usage, { worker })`; the SDK can repeat a
 * message per content block), so a stopped run's use is still counted. `onMessage(msg)` sees every
 * assistant message. Resolves { subtype, dollars, modelUsage, isError, text, lastText, error? }; never
 * throws for a failed run.
 */
export async function consumeQuery({ query, prompt, options, abortController, model, onUsage = () => {}, onMessage = () => {}, logs = null, area = 'sites' }) {
  const out = { subtype: null, dollars: 0, modelUsage: null, text: '', lastText: '' };
  const seenIds = new Set();
  let q = null;
  try {
    q = query({ prompt, options });
    const stopped = new Promise((_, reject) => {
      const fail = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      if (abortController.signal.aborted) fail(); else abortController.signal.addEventListener('abort', fail, { once: true });
    });
    stopped.catch(() => {});
    const it = q[Symbol.asyncIterator]();
    for (;;) {
      const step = await Promise.race([it.next(), stopped]);
      if (step.done) break;
      const msg = step.value;
      if (msg?.type === 'assistant') {
        const usage = msg.message?.usage;
        const mid = msg.message?.id;
        if (usage && !(mid && seenIds.has(mid))) {
          if (mid) seenIds.add(mid);
          // A team member's calls come with the Agent call that started it (parent_tool_use_id); the lead's don't.
          try { onUsage(msg.message?.model || model, usage, { worker: !!msg.parent_tool_use_id }); } catch { /* counting never stops the run */ }
        }
        // The lead's latest words, kept in case the run is stopped before its final answer.
        if (!msg.parent_tool_use_id) {
          const words = (msg.message?.content || []).filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim();
          if (words) out.lastText = words;
        }
        try { onMessage(msg); } catch { /* watching never stops the run */ }
      } else if (msg?.type === 'result') {
        out.subtype = msg.subtype;
        out.dollars = Number(msg.total_cost_usd) || 0;
        out.modelUsage = msg.modelUsage || null;
        out.isError = !!msg.is_error;
        out.text = typeof msg.result === 'string' ? msg.result : '';
      }
    }
  } catch (err) {
    // A one-shot query() throws after its error result (budget reached, sandbox, process exit).
    if (!out.subtype) out.error = abortController.signal.aborted ? 'aborted' : (err?.name || 'error');
    if (!abortController.signal.aborted) logs?.error(area, `the agent run ended with an error (${err?.name || 'error'})`);
  } finally {
    try { q?.close?.(); } catch { /* already closed */ }
  }
  return out;
}

/**
 * Run the team. Resolves { subtype, dollars, modelUsage, refused, error? }; never throws for a failed
 * run (the caller decides what to say). `onRole(role)` the first time the lead hands work to a member;
 * `onUsage(model, usage, { worker })` for every model call, as it happens.
 */
export async function runAgents({ query, root, jobDir, team, model, workerModel = SITE_WORKER_MODEL, maxBudgetUsd, apiKey, signal, request, onRole = () => {}, onUsage = () => {}, logs = null, home, gitDir = null, indexFile = null, runCommand = null, platform = process.platform }) {
  makeRunFolders(jobDir);
  const roles = team.map((t) => t.role);
  const ctx = { root, roles };
  let refused = 0;
  const ownTool = isWindows(platform);
  const judge = (name, input) => {
    // On Windows there is no shell: Jarvis's own command tool is judged as a Bash call, and Bash itself is refused.
    const v = ownTool && (name === 'Bash' || name === 'PowerShell') ? { ok: false, reason: `Refused: use ${COMMAND_TOOL} for commands.` }
      : judgeToolCall(ownTool && name === COMMAND_TOOL ? 'Bash' : name, input, ctx);
    if (!v.ok) refused += 1;
    return v;
  };
  const abortController = new AbortController();
  const onAbort = () => abortController.abort();
  if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
  // The agents' commands: run by Jarvis in its own sandbox, fenced to this job's folder (agent-commands.js).
  const commands = createAgentCommands({ run: runCommand || createRunner({ roots: [jobDir] }), root, jobDir, gitDir, indexFile, signal: abortController.signal, logs });
  const deny = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
  const guard = async (input) => {
    const v = judge(input?.tool_name, input?.tool_input);
    if (!v.ok) return deny(v.reason);
    if (input?.tool_name !== 'Bash') return {};
    const { show } = await commands.execute(input.tool_input.command);
    if (abortController.signal.aborted) return deny('Stopped.');
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { command: show, description: String(input.tool_input.description || '').slice(0, 100), timeout: 30_000 } } };
  };
  const canUseTool = async (name, input) => {
    // Bash (never on Windows): only Jarvis's own "show the saved output" commands; a command an agent wrote never runs here.
    if (name === 'Bash' && !ownTool) {
      if (commands.isIssued(input?.command) && !input?.run_in_background && !input?.dangerouslyDisableSandbox) return { behavior: 'allow', updatedInput: input };
      refused += 1;
      return { behavior: 'deny', message: 'Refused: commands run only in Jarvis\'s sandbox.' };
    }
    const v = judge(name, input);
    return v.ok ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: v.reason };
  };

  const server = ownTool ? await commandServer({
    allowed: ALLOWED_COMMANDS_TEXT,
    execute: async (command) => { const v = judgeToolCall('Bash', { command }, ctx); return v.ok ? commands.run(command) : { output: v.reason, code: 1 }; },
  }) : null;
  const options = agentOptions({ root, jobDir, team, model, workerModel, maxBudgetUsd, apiKey, abortController, guard, canUseTool, commands: server });
  delete options._roles;
  const announced = new Set();
  const onMessage = (msg) => {
    for (const b of msg.message?.content || []) {
      if (b?.type !== 'tool_use' || (b.name !== 'Agent' && b.name !== 'Task')) continue;
      const role = b.input?.subagent_type;
      if (roles.includes(role) && !announced.has(role)) { announced.add(role); onRole(role); }
    }
  };
  let out;
  try {
    out = await consumeQuery({ query, prompt: `The owner's request for their website: ${request}`, options, abortController, model, onUsage, onMessage, logs, area: 'sites' });
  } finally {
    signal?.removeEventListener?.('abort', onAbort);
  }
  out.refused = refused;
  return out;
}
