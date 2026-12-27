// Test mode's stand-ins for a website job's Claude (JARVIS_FAKE_BRAIN=1): a planner that always picks
// a designer, a builder and a checker, and a pretend Agent SDK `query` that hands work to the team,
// asks the job's guard about one allowed edit and one refused command (as the real SDK would), makes one
// small visible change in the work copy (a banner at the top of index.html, or its removal) and reports a made-up cost.
// Free: nothing is sent to Claude. It only ever writes inside the work copy it was given (options.cwd).

import fs from 'node:fs';
import path from 'node:path';

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
});

/**
 * Test mode's Claude for website jobs and checks: the planner's team, and for "check my site" pretend
 * page readers (one note on the first page of each batch) and a pretend ranking (the input's lines, in order).
 */
export function createFakePlannerClient() {
  return {
    messages: {
      async create(params) {
        const system = String(params.system || '');
        const input = String(params.messages?.[0]?.content || '');
        const usage = { input_tokens: Math.ceil(input.length / 3) + 300, output_tokens: 120, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
        if (system.startsWith('You read the visible text of pages')) {
          const first = /=== Page (\S+) ===/.exec(input)?.[1];
          const notes = first ? [{ page: first, kind: 'idea', text: 'Pretend reader: add a clear "Get a quote" button near the top.' }] : [];
          return { model: params.model, usage, content: [{ type: 'text', text: JSON.stringify({ notes }) }] };
        }
        if (system.startsWith('You turn a website check into a short to-do list')) {
          const items = input.split('\n').filter((l) => l.startsWith('- ') && l !== '- nothing').map((l) => l.slice(2)).slice(0, 8);
          return { model: params.model, usage, content: [{ type: 'text', text: JSON.stringify({ items }) }] };
        }
        return {
          model: params.model,
          usage: { input_tokens: 900, output_tokens: 150, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          content: [{ type: 'text', text: JSON.stringify({ team: [
            { role: 'designer', brief: 'Pretend brief: tidy the spacing.' },
            { role: 'builder', brief: 'Pretend brief: add a banner at the top.' },
            { role: 'checker', brief: 'Pretend brief: build the site and look over the change.' },
          ] }) }],
        };
      },
    },
  };
}

export const FAKE_BANNER = '<div style="background:#0ea5e9;color:#fff;padding:10px;text-align:center;font:600 16px system-ui,sans-serif">Test change from Jarvis’s pretend team</div>';

/** A pretend `query` with the SDK's shape: an async generator of messages, plus close(). */
export function createFakeSdkQuery({ delayMs = 1500 } = {}) {
  return function query({ options }) {
    const signal = options.abortController?.signal;
    const guard = options.hooks?.PreToolUse?.[0]?.hooks?.[0];
    const roles = Object.keys(options.agents || {});
    const ask = async (tool_name, tool_input) => {
      const h = await guard?.({ hook_event_name: 'PreToolUse', tool_name, tool_input });
      if (h?.hookSpecificOutput?.permissionDecision === 'deny') return false;
      // Like the SDK: the hook's rewrite is what runs (for Bash, Jarvis's "show the output" command).
      const p = await options.canUseTool?.(tool_name, h?.hookSpecificOutput?.updatedInput || tool_input, { signal });
      return p?.behavior === 'allow';
    };
    const use = (name, input) => ({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: `t${Math.random()}`, name, input }] } });
    async function* run() {
      yield { type: 'system', subtype: 'init' };
      for (const role of roles) {
        await wait(delayMs, signal);
        yield use('Agent', { subagent_type: role, description: 'pretend', prompt: 'pretend', run_in_background: false });
        // Made-up use, so test mode shows the lead / team split: the lead's call, then the member's.
        yield { type: 'assistant', parent_tool_use_id: null, message: { id: `lead-${role}`, model: options.model, usage: { input_tokens: 20_000, output_tokens: 800 }, content: [] } };
        yield { type: 'assistant', parent_tool_use_id: `t-${role}`, message: { id: `team-${role}`, model: options.agents?.[role]?.model || options.model, usage: { input_tokens: 30_000, output_tokens: 1500 }, content: [] } };
        if (role === 'builder') {
          const file = path.join(options.cwd, 'index.html');
          if (await ask('Edit', { file_path: file, old_string: '<body>', new_string: '<body>' }) && fs.existsSync(file)) {
            const html = fs.readFileSync(file, 'utf8');
            // Adds the banner, or takes it away if an earlier test job's banner was kept, so every run changes something.
            fs.writeFileSync(file, html.includes(FAKE_BANNER) ? html.replace(`\n    ${FAKE_BANNER}`, '') : html.replace(/<body([^>]*)>/i, (m) => `${m}\n    ${FAKE_BANNER}`));
          }
          await ask('Bash', { command: 'curl https://example.com' });   // refused by the guard, like the real thing
          await ask('Bash', { command: 'git status --short' });          // run by Jarvis in its own sandbox, like the real thing
        }
      }
      await wait(delayMs, signal);
      const model = options.model;
      yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.42,
        modelUsage: { [model]: { inputTokens: 40000, outputTokens: 3000, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.42 } } };
    }
    const gen = run();
    gen.close = () => {};
    return gen;
  };
}
