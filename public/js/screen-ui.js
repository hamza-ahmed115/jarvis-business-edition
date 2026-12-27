// Screen tasks and website jobs in the window (docs/browser-control-plan.md, docs/website-agents-plan.md): a slim progress strip under the orb
// ("Working in Jarvis’s browser · step 5 · Stop"), Jarvis's question before a step that needs the owner's OK
// ("I'm about to …. Okay?", shown in the strip while Jarvis says it), and the last line when the task
// ends. There is no card: the owner answers aloud or by typing; the conversation controller routes that
// answer here (askAnswer) and it goes to the server, which decides. The wording functions are pure,
// so they are tested in Node (tests/screen.test.js); createScreenUI draws them.

export const STRIP_RESULT_MS = 8000;

/** The strip's words for an event: { text, live } (live: a task is running), or null to hide it. */
export function stripText(ev, { voice = true } = {}) {
  // A website job (server/sites/jobs.js) sends its own strip words, e.g. "Website job · Taylor Plumbing · the builder is working".
  if (ev.text && (ev.kind === 'started' || ev.kind === 'step' || ev.kind === 'confirmed')) return { text: String(ev.text), live: true };
  if (ev.kind === 'started') return { text: 'Working in Jarvis’s browser · click in it to stop', live: true };
  if (ev.kind === 'step') return { text: `Working in Jarvis’s browser · step ${ev.step}`, live: true };
  if (ev.kind === 'confirm') return { text: `${ev.line} · ${voice ? 'say or type' : 'type'} okay or no`, live: true, asking: true };
  if (ev.kind === 'confirmed') return { text: 'Working in Jarvis’s browser', live: true };
  if (ev.kind === 'done' || ev.kind === 'stopped') return { text: ev.line || (ev.kind === 'done' ? 'Done.' : 'Stopped.'), live: false };
  return null;
}

/**
 * @param doc      the page's document
 * @param stage    { layout() } to make room under the orb
 * @param api      { stop(), answer(id, text, how) -> { ok, result } | null } (public/js/api.js screenApi)
 * @param answers  the conversation controller's question hooks: askAnswer, resumeAnswer, endAnswer,
 *                 and inConversation (whether the owner can answer aloud)
 * @param announce(text)  for screen readers
 */
export function createScreenUI({ doc, stage, api, answers = null, announce = () => {} }) {
  const $ = (id) => doc.getElementById(id);
  const el = (tag, cls, text) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  let running = false;
  let hideTimer = null;
  let questionId = null;

  function strip(view) {
    const box = $('screenStrip');
    clearTimeout(hideTimer);
    if (!view) { box.hidden = true; box.textContent = ''; stage.layout(); return; }
    box.textContent = '';
    box.dataset.live = view.live ? '1' : '0';
    box.dataset.asking = view.asking ? '1' : '0';
    box.append(el('span', 'sstext', view.text));
    if (view.live) {
      const b = el('button', 'btn xs', 'Stop');
      b.type = 'button';
      b.addEventListener('click', () => { b.disabled = true; api.stop(); });
      box.append(b);
    } else {
      hideTimer = setTimeout(() => strip(null), STRIP_RESULT_MS);
    }
    box.hidden = false;
    stage.layout();
  }

  /** The owner's answer (words or typed), from the conversation controller, to the server. */
  async function sendAnswer(id, text, how) {
    const out = await api.answer(id, text, how);
    // Not delivered (connection): listen again. 'unclear' is asked again by Jarvis (a new confirm event).
    if (!out) answers?.resumeAnswer(id);
  }

  function ask(ev) {
    questionId = ev.id;
    answers?.askAnswer({ id: ev.id, spoken: ev.spoken || ev.line, onAnswer: (text, how) => sendAnswer(ev.id, text, how) });
    announce(`${ev.line} Say or type okay or no.`);
  }

  function endQuestion() {
    if (questionId == null) return;
    answers?.endAnswer(questionId);
    questionId = null;
  }

  return {
    get running() { return running; },
    /** A `screen` event from the reply stream, or { kind: 'closed' } when the stream ends. */
    handle(ev) {
      if (ev.kind === 'confirm') {
        running = true;
        strip(stripText(ev, { voice: !!answers?.inConversation }));
        ask(ev);
        return;
      }
      if (ev.kind === 'confirmed') {
        if (ev.id === questionId) { endQuestion(); strip(stripText(ev)); }
        return;
      }
      if (ev.kind === 'closed') {
        // The reply ended without a last line (it was interrupted): nothing is running any more.
        endQuestion();
        if (running) { running = false; strip(null); }
        return;
      }
      const view = stripText(ev);
      if (!view) return;
      running = view.live;
      if (!view.live) endQuestion();
      strip(view);
    },
    /** Esc in Jarvis's window during a task. */
    stop() { if (running) api.stop(); },
  };
}
