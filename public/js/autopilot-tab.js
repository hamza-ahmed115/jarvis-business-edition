// The Autopilot tab on the Business page: what waits for the owner, what Jarvis may do alone, jobs done ahead, how the
// owner decides, and the second Jarvis. One part is open at a time, so the page stays short. Every change is a click here.

const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const ERRORS = {
  gone: 'That’s no longer there. The page is up to date now.', full: 'That’s the most Jarvis can keep. Remove one first.', save: 'That didn’t save on this computer. Try again.',
  empty: 'Type it first.', changed: 'There’s a newer comparison. Look at that one first.', 'no-agents': 'Add an agent on the Agents tab first. It does the work.', number: 'Pick a number from 1 to 10.',
};
const MISSING = { title: 'Give the job a name.', brief: 'Say what the agent should do.', agent: 'Pick which agent does it.', days: 'Tick at least one day.', time: 'Pick a time.' };
const TOO_LITTLE = { look: 'requests to Jarvis', learn: 'answers on approval cards', second: 'recent questions and answers' };
const ANSWER = { yes: 'yes', no: 'no', draft: 'save as a draft', 'no guess': 'nothing' };
const when = (ms) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const dayText = (l) => (l.length === 7 ? 'Every day' : DAYS.filter(([n]) => l.includes(n)).map(([, d]) => d).join(', '));

export function createAutopilotTab() {
  const st = { view: null, open: '', edit: null, busy: '', msg: '', ok: false, removing: null };
  const take = (out) => { if (out.report) st.view = out; };
  async function act(api, name, body = {}, { ok = '', busy = '' } = {}) {
    st.msg = ''; st.busy = busy; if (busy) api.render();
    let out;
    try { out = await api.bizPost(`auto/${name}`, body); } catch { out = { ok: false, kind: 'claude' }; }
    st.busy = ''; take(out); st.ok = !!out.ok;
    st.msg = out.ok ? (typeof ok === 'function' ? ok(out) : ok)
      : out.kind === 'too-little' ? `Too early: Jarvis needs ${out.need} ${TOO_LITTLE[name]} to go on and has ${out.have}. Use it for a few more days.`
        : out.kind === 'missing' ? MISSING[out.problem] : ERRORS[out.kind] || api.writeError(out.kind);
    return out;
  }

  function waiting(v, esc) {
    const r = v.report;
    return `<h3 class="qh">What’s waiting for you</h3><p>${esc(r.summary)}</p>
      ${r.waiting.length ? `<div class="leadlist">${r.waiting.map((w) => `<div class="lead-row"><div class="lead-top"><div class="grow"><div><b>${esc(w.what)}</b></div>${w.since ? `<div class="foot">Oldest waiting ${esc(w.since)}</div>` : ''}</div><button type="button" class="btn xs" data-act="ap-go" data-id="${esc(w.go)}">Open</button></div></div>`).join('')}</div>` : ''}
      ${r.kinds.length ? `<ul class="privlist">${r.kinds.map((k) => `<li>${esc(k.title)}: asked ${k.asked}, you said yes ${k.yes}, no ${k.no}${k.missed ? `, ${k.missed} timed out` : ''}${k.waitText ? `. You usually answer in ${esc(k.waitText)}` : ''}.</li>`).join('')}</ul>` : ''}`;
  }
  const alone = (v, esc) => `
    <p>Everything here starts off. Emails, your calendar, money and new agents are never on this list. Each thing done is on the Activity page.</p>
    <fieldset class="toolpick"><legend>Jarvis may, without asking</legend>${v.limits.rules.map((r) => `<label><input type="checkbox" data-act="ap-rule" data-id="${esc(r.id)}"${r.on ? ' checked' : ''}> ${esc(r.label)}</label>`).join('')}</fieldset>
    <div class="bizrow"><label class="fld"><span>Most paid jobs a day started this way</span><input type="number" min="1" max="10" data-perday value="${v.limits.perDay}"></label><button type="button" class="btn" data-act="ap-perday">Save</button><span class="foot">${v.limits.usedToday} used today. One fact check stops at about 50 cents; the others cost less. Drafting replies also reads your inbox once an hour.</span></div>`;

  function jobForm(v, esc) {
    const e = st.edit;
    return `<div class="lead-row agentform"><h3>${e.id ? 'Change this job' : 'New job'}</h3>
      <div class="bizrow"><label class="fld grow"><span>Name</span><input data-j="title" maxlength="80" value="${esc(e.title)}" placeholder="For example: Monday market round-up"></label>
        <label class="fld"><span>Done by</span><select data-j="agent">${v.agents.map((a) => `<option value="${esc(a.id)}"${a.id === e.agentId ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
        <label class="fld"><span>At</span><input type="time" data-j="time" value="${esc(e.time)}"></label></div>
      <label class="fld"><span>What it should do</span><textarea data-j="brief" rows="4" maxlength="3000">${esc(e.brief)}</textarea></label>
      <fieldset class="toolpick daypick"><legend>On</legend>${DAYS.map(([n, d]) => `<label><input type="checkbox" data-day="${n}"${e.days.includes(n) ? ' checked' : ''}> ${d}</label>`).join('')}</fieldset>
      <div class="btns"><button type="button" class="btn primary" data-act="ap-job-save">Save</button><button type="button" class="btn" data-act="ap-job-cancel">Cancel</button></div></div>`;
  }
  function ahead(v, esc) {
    const a = v.ahead;
    const line = (j) => `<div class="foot">${esc(dayText(j.days))} at ${esc(j.time)}, by the ${esc(j.agent || 'removed')} agent</div>`;
    return `<p>An agent does the job at its time, so it’s ready when you want it. Jarvis has to be running. Each job stops at about 50 cents.</p>
      <div class="btns"><button type="button" class="btn" data-act="ap-look"${st.busy ? ' disabled' : ''}>${st.busy === 'look' ? 'Reading your requests…' : 'Suggest from what I ask for'}</button><button type="button" class="btn" data-act="ap-job-new">New job</button></div>
      ${st.edit && !st.edit.id ? jobForm(v, esc) : ''}
      ${a.ideas.map((i) => `<div class="lead-row waiting"><div><b>${esc(i.title)}</b>${line(i)}<div class="foot">You asked on ${esc(i.seen.map(when).join(', '))}</div></div><div class="swap"><div><b>What the agent will be told</b><p>${esc(i.brief)}</p></div></div>
        <div class="btns"><button type="button" class="btn primary" data-act="ap-job-yes" data-id="${esc(i.id)}">Yes, do this</button><button type="button" class="btn" data-act="ap-job-no" data-id="${esc(i.id)}">No thanks</button></div></div>`).join('')}
      ${a.jobs.map((j) => (st.edit?.id === j.id ? jobForm(v, esc) : `<div class="lead-row"><div class="lead-top"><div class="grow"><div><b>${esc(j.title)}</b>${j.on ? '' : ' <span class="tag amber">Off</span>'}</div>${line(j)}${j.problem ? `<div>${esc(j.problem)}</div>` : j.lastRun ? `<div class="foot">Last done ${esc(when(j.lastRun))}. The result is on the Agents tab.</div>` : ''}</div>
        <button type="button" class="btn xs" data-act="ap-job-on" data-id="${esc(j.id)}" data-on="${!j.on}">${j.on ? 'Turn off' : 'Turn on'}</button><button type="button" class="btn xs" data-act="ap-job-edit" data-id="${esc(j.id)}">Change</button><button type="button" class="btn xs" data-act="ap-job-remove" data-id="${esc(j.id)}">${st.removing === j.id ? 'Yes, remove' : 'Remove'}</button></div></div>`)).join('')}`;
  }
  function decides(v, esc) {
    const d = v.decisions;
    const t = d.test;
    return `<p>Jarvis studies your past answers on approval cards, then guesses ones it wasn’t shown. Habits only help it suggest better. They never count as your yes.</p>
      <div class="btns"><button type="button" class="btn" data-act="ap-learn"${st.busy ? ' disabled' : ''}>${st.busy === 'learn' ? 'Learning and testing…' : t ? 'Learn and test again' : 'Learn and test'}</button><span class="foot">${d.have} past answers so far${d.have < d.need ? `; it needs ${d.need}` : ''}.</span></div>
      ${t ? `<p><b>It got ${t.right} of ${t.total} right.</b> Always guessing yes would get ${t.alwaysYes}.${t.right <= t.alwaysYes ? ' So it hasn’t learned anything useful yet.' : ''}</p>
        ${t.misses.length ? `<b>What it got wrong</b><ul class="privlist">${t.misses.map((m) => `<li>${esc(m.title)} (${esc(when(m.at))}): it guessed ${esc(ANSWER[m.guessed])}, you said ${esc(ANSWER[m.answer])}.</li>`).join('')}</ul>` : ''}` : ''}
      ${d.ideas.map((h) => `<div class="lead-row waiting"><div class="lead-top"><div class="grow"><div>${esc(h.text)}</div><div class="foot">Seen ${h.seen} times</div></div><button type="button" class="btn xs" data-act="ap-habit-yes" data-id="${esc(h.id)}">Yes, that’s me</button><button type="button" class="btn xs" data-act="ap-habit-no" data-id="${esc(h.id)}">No</button></div></div>`).join('')}
      ${d.habits.length ? `<b>Jarvis goes by</b><ul class="agentruns">${d.habits.map((h) => `<li><div class="lead-top"><div class="grow">${esc(h.text)}</div><button type="button" class="btn xs" data-act="ap-habit-remove" data-id="${esc(h.id)}">Remove</button></div></li>`).join('')}</ul>` : ''}
      <div class="bizrow"><label class="fld grow"><span>Tell it how you decide</span><input data-habit maxlength="240" placeholder="For example: When it’s a Friday afternoon, offer Monday instead"></label><button type="button" class="btn" data-act="ap-habit-add">Add</button></div>`;
  }
  function second(v, esc) {
    const s = v.second;
    const r = s.result;
    return `<p>Jarvis writes improved working notes for a second version of itself. Both answer the same questions of yours, and a judge that doesn’t know which is which picks the better one. You decide whether to switch.</p>
      <div class="btns"><button type="button" class="btn" data-act="ap-second"${st.busy ? ' disabled' : ''}>${st.busy === 'second' ? 'Comparing, about a minute…' : r ? 'Compare again' : 'Compare them'}</button><span class="foot">Up to 16 short Claude requests.</span></div>
      ${r ? `<p><b>${r.second > r.first ? 'The second Jarvis did better.' : r.first > r.second ? 'Your current Jarvis did better.' : 'It’s a draw.'}</b> Second: ${r.second}, current: ${r.first}, no difference: ${r.same}. That’s only ${r.total} question${r.total === 1 ? '' : 's'}, so read the answers too.</p>
        ${r.found?.length ? `<b>What it wants to do better</b><ul class="privlist">${r.found.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
        ${(r.tasks || []).map((t) => `<div class="lead-row"><div><b>${esc(t.ask)}</b></div><div class="swap"><div><b>Current${t.better === 'first' ? ' (better)' : ''}</b><p>${esc(t.first)}</p></div><div><b>Second${t.better === 'second' ? ' (better)' : ''}</b><p>${esc(t.second)}</p></div></div>${t.why ? `<div class="foot">${esc(t.why)}</div>` : ''}</div>`).join('')}
        <div class="swap"><div><b>The second Jarvis’s notes</b><p>${esc(r.notes)}</p></div></div>
        <div class="btns">${r.inUse ? '<span class="tag ok">In use</span>' : `<button type="button" class="btn${r.second > r.first ? ' primary' : ''}" data-act="ap-second-use" data-id="${r.at}">Switch to the second Jarvis</button>`}</div>` : ''}
      ${s.canUndo ? '<div class="btns"><button type="button" class="btn" data-act="ap-second-undo">Go back to how Jarvis was</button></div>' : ''}`;
  }

  const PARTS = [
    ['alone', 'What Jarvis may do alone', (v) => { const n = v.limits.rules.filter((r) => r.on).length; return n ? `${n} on` : 'All off'; }, alone],
    ['ahead', 'Jobs done before you ask', (v) => (v.ahead.ideas.length ? `${v.ahead.ideas.length} suggested` : `${v.ahead.jobs.length || 'None yet'}`), ahead],
    ['decides', 'How you decide', (v) => (v.decisions.test ? `${v.decisions.test.right} of ${v.decisions.test.total} right` : 'Not tested yet'), decides],
    ['second', 'A second Jarvis', (v) => (v.second.result ? (v.second.result.inUse ? 'In use' : 'Compared') : 'Not compared yet'), second],
  ];

  return {
    id: 'autopilot',
    label: 'Autopilot',
    async load(_s, api) { st.msg = ''; st.edit = null; st.removing = null; take(await api.bizPost('auto/get')); },
    render(_s, api) {
      const { esc } = api;
      const v = st.view;
      if (!v) return '<p>Jarvis couldn’t load this. Close the page and open it again.</p>';
      const note = st.msg ? `<p class="${st.ok ? 'ok' : 'err'}" role="status">${esc(st.msg)}</p>` : '';
      return `<div class="agentspage"><p class="lead">What’s held up, and what Jarvis can take off your hands. Nothing is sent, booked or spent beyond the limits you set.</p>
        ${st.open ? '' : note}${waiting(v, esc)}
        <div class="autoparts">${PARTS.map(([id, title, sum, body]) => `<section><button type="button" class="autohead" data-act="ap-part" data-id="${id}" aria-expanded="${st.open === id}"><b>${title}</b><span class="foot">${esc(sum(v))}</span></button>${st.open === id ? `<div class="autobody">${note}${body(v, esc)}</div>` : ''}</section>`).join('')}</div></div>`;
    },
    async onAct(name, b, _s, api) {
      const id = b.dataset.id;
      const q = (s) => api.sheet().querySelector(s);
      if (name === 'ap-go') { q(`[data-tab="${CSS.escape(id)}"]`)?.click(); return; }
      if (name === 'ap-part') { st.open = st.open === id ? '' : id; st.msg = ''; st.edit = null; st.removing = null; api.render(); q(`[data-act="ap-part"][data-id="${id}"]`)?.focus(); return; }
      const job = st.view.ahead.jobs.find((j) => j.id === id);
      if (name === 'ap-job-new') {
        if (!st.view.agents.length) { st.ok = false; st.msg = ERRORS['no-agents']; } else st.edit = { title: '', brief: '', agentId: st.view.agents[0].id, days: [1], time: '07:30' };
        api.render(); q('[data-j="title"]')?.focus(); return;
      }
      if (name === 'ap-job-edit') { st.edit = { ...job }; st.msg = ''; api.render(); q('[data-j="title"]')?.focus(); return; }
      if (name === 'ap-job-cancel') { st.edit = null; st.msg = ''; api.render(); return; }
      if (name === 'ap-job-remove' && st.removing !== id) { st.removing = id; api.render(); q(`[data-act="ap-job-remove"][data-id="${CSS.escape(id)}"]`)?.focus(); return; }
      st.removing = null;
      if (name === 'ap-job-save') {
        const val = (k) => q(`[data-j="${k}"]`)?.value ?? '';
        st.edit = { id: st.edit?.id, title: val('title'), brief: val('brief'), agentId: val('agent'), time: val('time'), days: [...api.sheet().querySelectorAll('[data-day]:checked')].map((x) => Number(x.dataset.day)) };
        const out = await act(api, 'job-save', { job: { ...st.edit, agent: st.edit.agentId } }, { ok: 'Saved. It starts at its next set time.' });
        if (out.ok) st.edit = null;
      } else if (name === 'ap-rule') await act(api, 'rule', { rule: id, on: b.checked }, { ok: 'Saved.' });
      else if (name === 'ap-perday') await act(api, 'per-day', { perDay: Number(q('[data-perday]')?.value) }, { ok: 'Saved.' });
      else if (name === 'ap-look') await act(api, 'look', {}, { busy: 'look', ok: (o) => (o.found ? '' : 'Jarvis found nothing you ask for again and again yet.') });
      else if (name === 'ap-learn') await act(api, 'learn', {}, { busy: 'learn' });
      else if (name === 'ap-second') await act(api, 'second', {}, { busy: 'second' });
      else if (name === 'ap-second-use') await act(api, 'second-use', { at: Number(id) }, { ok: 'Done. Jarvis uses these notes from its next answer.' });
      else if (name === 'ap-job-on') await act(api, 'job-on', { id, on: b.dataset.on === 'true' }, { ok: 'Saved.' });
      else if (name === 'ap-habit-add') { const text = q('[data-habit]')?.value ?? ''; await act(api, 'habit-add', { text }, { ok: 'Added. Jarvis uses it from its next answer.' }); }
      else {
        const plain = { 'ap-job-yes': ['job-yes', 'Set up. It starts at its next set time.'], 'ap-job-no': ['job-no', 'OK, not set up.'], 'ap-job-remove': ['job-remove', 'Removed.'], 'ap-habit-yes': ['habit-yes', 'Jarvis goes by it from now on.'], 'ap-habit-no': ['habit-no', 'OK, forgotten.'], 'ap-habit-remove': ['habit-remove', 'Removed.'], 'ap-second-undo': ['second-undo', 'Jarvis is back to how it was.'] }[name];
        if (!plain) return;
        await act(api, plain[0], { id }, { ok: plain[1] });
      }
      api.render();
    },
  };
}
