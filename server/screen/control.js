// Screen control's front desk: one screen task at a time, the Stop button, the questions, the
// Activity row and the log line. The loop itself is in agent.js.
//
// Questions (ask_owner_first): Jarvis says "I'm about to …. Okay?" and the owner answers aloud or by typing.
// Jarvis's own page sends the owner's reply by POST /api/screen/decide (server/app.js checks the Origin, as for
// every other endpoint), and it is classified here in code (answer.js): a clear yes approves, a clear
// no cancels; an unclear reply gets "Sorry, okay or no?" once, and a second unclear one cancels. While a
// question waits no action runs, so nothing in the Jarvis browser can answer it. No answer in 2 minutes
// counts as Cancel. Activity keeps the step, the outcome and how it was answered, never the owner's words.

import { runScreenTask, LINES, CONFIRM_MS, SCREEN_MODELS, DEFAULT_SCREEN_MODEL, MAX_STEPS, MAX_MINUTES, MAX_DOLLARS } from './agent.js';
import { failReason } from './shared.js';
import { classifyAnswer } from './answer.js';

const STATES = { done: 'done', stopped: 'stopped', cancelled: 'cancelled', failed: 'failed' };

/**
 * @param makeClient  () => an Anthropic client for this task, or null (no key)
 * @param hands       Jarvis's browser (server/screen/chrome-hands.js) or the test stand-in (fake-hands.js)
 * @param settings    the settings store (screenModel, screenDollars, screenSteps, screenMinutes)
 * @param spend       the monthly meter: every Claude call is counted, and a paused month stops the task
 * @param activity    one row per task
 */
export function createScreenControl({
  makeClient, hands, settings, spend, activity, logs = null, port, now = Date.now,
  confirmMs = CONFIRM_MS, sleep, timers = { set: (f, ms) => setTimeout(f, ms), clear: (t) => clearTimeout(t) },
} = {}) {
  let current = null;   // { id, abort, pending: { id, resolve, timer } | null }
  let seq = 0;

  /** The question has been asked aloud (agent.js); wait for the owner's answer, the 2-minute timeout or a stop. */
  function askOwner(task, emit, say, { step, line }) {
    return new Promise((resolve) => {
      const id = `c${++seq}`;
      const finish = (answer, how) => {
        if (task.pending?.id !== id) return;
        timers.clear(task.pending.timer);
        task.pending = null;
        emit({ type: 'screen', kind: 'confirmed', id, answer });
        resolve(how ? { answer, how } : answer);
      };
      // The page listens for the owner's answer only once this event arrives (after the spoken question) and
      // Jarvis has finished saying it. `spoken` is what Jarvis just said (for echo checks), `line` the strip.
      const ask = (spoken = line) => emit({ type: 'screen', kind: 'confirm', id, line, spoken, remainingMs: confirmMs });
      task.pending = { id, resolve: finish, unclear: 0, timer: timers.set(() => finish('timeout'), confirmMs), say, ask };
      if (task.abort.signal.aborted) { finish('stopped'); return; }
      ask();
    });
  }

  function limits() {
    const s = settings?.get?.() || {};
    return {
      model: SCREEN_MODELS.includes(s.screenModel) ? s.screenModel : DEFAULT_SCREEN_MODEL,
      maxSteps: s.screenSteps || MAX_STEPS,
      maxMs: (s.screenMinutes || MAX_MINUTES) * 60000,
      maxDollars: s.screenDollars || MAX_DOLLARS,
    };
  }

  return {
    get running() { return !!current; },

    /**
     * Run one task. `emit(ev)` sends page events, `say(line)` speaks a short line, `signal` is the
     * reply's own abort (the owner interrupted). Resolves the agent's result ({ outcome, line, ... }).
     */
    async run(taskText, { emit = () => {}, say = () => {}, signal = null } = {}) {
      if (current) return { outcome: 'busy', reason: 'busy', line: LINES.busy, steps: 0, confirms: [] };
      const task = { id: `s${now().toString(36)}${++seq}`, abort: new AbortController(), pending: null };
      current = task;
      const onOuter = () => { task.abort.abort('interrupted'); task.pending?.resolve('stopped'); };
      if (signal?.aborted) onOuter(); else signal?.addEventListener('abort', onOuter, { once: true });
      const startedAt = now();
      const lim = limits();
      let result;
      try {
        const client = makeClient?.();
        if (!client) result = { outcome: 'failed', reason: 'claude-key', line: LINES.claude, steps: 0, confirms: [], ms: 0 };
        else {
          result = await runScreenTask(taskText, {
            client, hands, model: lim.model, limits: lim, spend, logs, now, port, signal: task.abort.signal,
            ...(sleep ? { sleep } : {}),
            emit: (ev) => emit({ type: 'screen', ...ev }),
            say,
            confirm: (c) => askOwner(task, emit, say, c),
          });
        }
      } catch (err) {
        logs?.error('screen', `the screen task failed (${failReason(err)})`);
        result = { outcome: 'failed', reason: 'error', line: LINES.failed, steps: 0, confirms: [], ms: now() - startedAt };
      } finally {
        signal?.removeEventListener?.('abort', onOuter);
        if (task.pending) task.pending.resolve('stopped');
        current = null;
      }
      emit({ type: 'screen', kind: result.outcome === 'done' ? 'done' : 'stopped', line: result.line, steps: result.steps });
      // Activity: what the owner asked, how it ended, the steps and the approvals (on this Mac only).
      activity?.record({
        id: task.id, kind: 'screen', proposedAt: startedAt, endedAt: now(), state: STATES[result.outcome] || 'failed',
        facts: { task: String(taskText).slice(0, 200) }, steps: result.steps, reason: result.reason, line: result.line,
        confirms: (result.confirms || []).map((c) => ({ at: c.at, step: c.step, answer: c.answer, ...(c.how ? { how: c.how } : {}) })),
      });
      // The log: counts, timings and the stop reason only (never the task, the screen or any text).
      logs?.event?.({ type: 'screen', outcome: result.outcome, reason: result.reason, steps: result.steps, ms: result.ms ?? now() - startedAt, confirms: (result.confirms || []).length, model: lim.model });
      return result;
    },

    /** Settings' "Open Jarvis's browser" (to sign in to sites): { ok } or { ok: false, line }. */
    async openBrowser() {
      try { return (await hands.open?.()) || { ok: false, line: 'Jarvis’s browser isn’t available here.' }; } catch (err) {
        logs?.error('screen', `opening the browser failed (${failReason(err)})`);
        return { ok: false, line: 'I couldn’t open Jarvis’s browser. Please try again.' };
      }
    },

    /** Jarvis is stopping: close its browser. */
    close() { return hands.close?.(); },

    /** The Stop button or Esc in Jarvis's window. True if a task was running. */
    stop() {
      if (!current) return false;
      current.abort.abort('stop');
      current.pending?.resolve('stopped');
      return true;
    },

    /**
     * The owner's answer to the question waiting now: { answer: what the owner said or typed, how: 'voice' | 'typed' },
     * classified here. The page's endpoint (app.js) only ever passes words; `decision` ('approve' |
     * 'cancel', already decided) is for code inside the server and its tests.
     * Returns false if `id` isn't the question waiting now, else 'approve' | 'cancel' | 'unclear'.
     */
    decide(id, decision, { answer = null, how = 'typed' } = {}) {
      const p = current?.pending;
      if (!p || p.id !== String(id)) return false;
      const by = how === 'voice' ? 'voice' : 'typed';
      let verdict = answer != null ? classifyAnswer(answer) : decision === 'approve' ? 'approve' : 'cancel';
      if (verdict === 'unclear') {
        p.unclear += 1;
        if (p.unclear < 2) {
          // Asked once more, aloud; the page listens again after this line (the same question id).
          p.say?.(LINES.again);
          p.ask(LINES.again);
          return 'unclear';
        }
        verdict = 'cancel';                       // a second unclear reply cancels
      }
      p.resolve(verdict, by);
      return verdict;
    },
  };
}
