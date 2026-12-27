// Test mode's stand-in for an agent job's Claude (JARVIS_FAKE_BRAIN=1): a pretend Agent SDK `query` that
// asks the job's guard about the tool calls a real agent might make (as the real SDK would), reports
// them to the job's counter as if they ran, hands work to the team when there is one, writes one small
// notes file when the job may write, and gives a made-up answer and cost. Free: nothing is sent to Claude
// and no web page is read. It only ever writes inside the job folder it was given (options.cwd).
//
// It also plays the owner's first real try at handing work on: a writer asked to turn "the research from earlier"
// into a Word document, with nothing in its inputs/ folder, tries to read the research outside its folder (the
// guard refuses), and ends "Blocked: …". When Jarvis hands the research on and runs it again, it reads inputs/,
// writes document.html (with a picture from the internet, which Jarvis strips) and ends "Done".

import fs from 'node:fs';
import path from 'node:path';

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }, { once: true });
});

export const FAKE_ANSWER = 'SUMMARY: This is a pretend answer from test mode: no web pages were read and nothing was paid for.\n\n'
  + '## Pretend result\n\n- This file was written by Jarvis from the pretend agent’s answer.\n- A real agent would put its findings and sources here.\n\nDone\n';
export const FAKE_BLOCKED = 'SUMMARY: I couldn’t read the earlier research, so I couldn’t write the document.\n\nI had only the brief to work from.\n\nBlocked: the earlier research results';

/** The pretend fact check: one fact confirmed, two wrong, one not found (so test mode shows the pause suggestion). */
export const FAKE_CHECK = 'SUMMARY: I checked four facts: one is right, two are wrong and one I couldn’t find.\n\n'
  + '- [SUPPORTED] A pretend fact (example.com)\n- [WRONG] The service costs £50. Should be: £65 (example.com/prices)\n'
  + '- [WRONG] It opens at 8am. Should be: 9am (example.com/hours)\n- [NOT FOUND] It has 20 staff (two searches)\n\nDone';

const escHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Test mode's stand-in for the Haiku result check: always "ok", with a made-up small cost. Free. */
export function createFakeCheckClient() {
  return {
    messages: {
      async create(params) {
        const input = String(params.messages?.[0]?.content || '');
        return {
          model: params.model, content: [{ type: 'text', text: '{"ok": true}' }],
          usage: { input_tokens: Math.ceil(input.length / 3) + 300, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        };
      },
    },
  };
}

/** A pretend `query` with the SDK's shape: an async generator of messages, plus close(). */
export function createFakeAgentQuery({ delayMs = 1200 } = {}) {
  return function query({ prompt, options }) {
    const signal = options.abortController?.signal;
    const guard = options.hooks?.PreToolUse?.[0]?.hooks?.[0];
    const counter = options.hooks?.PostToolUse?.[0]?.hooks?.[0];
    const tools = options.tools || [];
    const ask = async (tool_name, tool_input, extra = {}) => {
      const h = await guard?.({ hook_event_name: 'PreToolUse', tool_name, tool_input, model: options.model, ...extra });
      if (h?.hookSpecificOutput?.permissionDecision === 'deny') return false;
      const p = await options.canUseTool?.(tool_name, tool_input, { signal, toolUseID: 't', ...(extra.agent_id ? { agentID: extra.agent_id } : {}) });
      return p?.behavior === 'allow';
    };
    const ran = (tool_name, tool_response) => counter?.({ hook_event_name: 'PostToolUse', tool_name, tool_input: {}, tool_response, model: options.model });
    const use = (name, input, parent = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id: `t${Math.random()}`, name, input }] } });
    const usage = (id, model, parent = null) => ({ type: 'assistant', parent_tool_use_id: parent, message: { id, model, usage: { input_tokens: 6000, output_tokens: 600 }, content: [{ type: 'text', text: 'Working on it.' }] } });
    async function* run() {
      yield { type: 'system', subtype: 'init' };
      await wait(delayMs, signal);
      yield usage('fake-1', options.model);
      if (tools.includes('WebSearch')) {
        if (await ask('WebSearch', { query: 'pretend search' })) await ran('WebSearch', { query: 'pretend search', results: [], durationSeconds: 1, searchCount: 1 });
        // Refused by the guard, like the real thing: Jarvis's own server on this Mac.
        await ask('WebFetch', { url: 'http://localhost:8765/api/status', prompt: 'pretend' });
      }
      const brief = String(prompt || '');
      if (tools.includes('Write') && !tools.includes('WebSearch') && /\b(earlier|research|previous)\b/i.test(brief)) {
        const dir = path.join(options.cwd, 'inputs');
        let inputs = [];
        try { inputs = fs.readdirSync(dir).filter((n) => !n.startsWith('.')); } catch { /* none handed on */ }
        if (!inputs.length) {
          // Like the first real try: told about a file outside its folder, it tries to read it; the guard refuses.
          await ask('Read', { file_path: path.join(path.dirname(options.cwd), 'earlier research', 'result.md') });
          await wait(delayMs, signal);
          yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0, result: FAKE_BLOCKED };
          return;
        }
        let text = '';
        for (const n of inputs) if (await ask('Read', { file_path: path.join(dir, n) })) text += `${fs.readFileSync(path.join(dir, n), 'utf8')}\n`;
        const page = path.join(options.cwd, 'document.html');
        if (String(options.systemPrompt || '').includes('document.html') && await ask('Write', { file_path: page, content: 'x' })) {
          const paras = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).slice(0, 40).map((p) => `<p>${escHtml(p)}</p>`).join('\n');
          fs.writeFileSync(page, `<html><body><h1>Pretend Word document</h1>\n<img src="https://example.com/pretend-picture.png">\n<p>Made by test mode’s pretend writer from: ${escHtml(inputs.join(', '))}.</p>\n${paras}\n</body></html>\n`, { mode: 0o600 });
        }
        await wait(delayMs, signal);
        yield usage('fake-2', options.model);
        yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0,
          result: `SUMMARY: The document is ready, made from the earlier research.\n\n## Pretend document\n\n- Made from: ${inputs.join(', ')}\n\nDone` };
        return;
      }
      if (tools.includes('Write')) {
        const file = path.join(options.cwd, 'notes.md');
        if (await ask('Write', { file_path: file, content: 'x' })) fs.writeFileSync(file, '# Pretend notes\n\nWritten by test mode’s pretend agent.\n', { mode: 0o600 });
      }
      for (const key of Object.keys(options.agents || {})) {
        await wait(delayMs, signal);
        if (await ask('Agent', { subagent_type: key, description: 'pretend', prompt: 'pretend', run_in_background: false })) {
          yield use('Agent', { subagent_type: key, description: 'pretend', prompt: 'pretend', run_in_background: false });
          yield usage(`fake-${key}`, options.agents[key].model, `t-${key}`);
        }
      }
      await wait(delayMs, signal);
      yield { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0, result: brief.includes('- [SUPPORTED]') ? FAKE_CHECK : FAKE_ANSWER };
    }
    const gen = run();
    gen.close = () => {};
    return gen;
  };
}
