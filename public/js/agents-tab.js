// The Agents tab on the Business page: the owner's saved agents (in teams, if they made any), what each may use and what it
// did lately, and Jarvis's own suggestions. An agent changes when the owner clicks here or asks Jarvis for it.

const TOOLS = [
  ['web', 'Search the web', 'Public pages only'],
  ['files', 'Read your added files', 'The ones on the Memory page'],
  ['write', 'Make files', 'In its own folder'],
  ['commands', 'Do calculations', 'Small, locked-down scripts'],
];
const TOOL_SHORT = { web: 'web', files: 'your files', write: 'makes files', commands: 'calculations' };
const ERRORS = {
  gone: 'That’s no longer there. The list is up to date now.',
  taken: 'You already have an agent with that name.',
  full: 'You have the most agents Jarvis can keep. Remove one first.',
  changed: 'This agent has changed since the suggestion was made, so nothing was applied. Run the review again.',
  save: 'That didn’t save on this computer. Try again.',
  empty: 'Type what you want it to do first.',
  'paused-agent': 'This agent is paused. Start it again first.',
  'no-result': 'There’s no saved result to check.',
};
const MISSING = { name: 'Give it a name, in letters.', job: 'Say what it’s for, in one line.', instructions: 'Write its instructions.' };
const cap = (s) => String(s || '').charAt(0).toUpperCase() + String(s || '').slice(1);
const day = (ms) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const STATES = { done: 'Done', stopped: 'Stopped', failed: 'Didn’t work' };

export function createAgentsTab({ sessionId = () => null } = {}) {
  const st = { view: null, edit: null, open: null, brief: null, removing: null, busy: '', msg: '', ok: false };
  let timer = null;

  const errorFor = (out, api) => (out.kind === 'missing' ? MISSING[out.problem] : null) || (out.kind === 'start' ? out.line : null) || ERRORS[out.kind] || api.writeError(out.kind);
  function take(out) { if (Array.isArray(out.agents)) st.view = out; }

  /** While an agent works or a review runs, look again every few seconds (only while this tab is showing). */
  function watch(api) {
    clearTimeout(timer);
    if (!st.view?.busy && !st.view?.reviewing) return;     // nothing is under way
    timer = setTimeout(async () => {
      if (!api.visible || !api.sheet().querySelector('.agentspage')) return;
      const typing = st.edit || st.brief;            // never redraw under the owner's typing
      const was = st.view?.busy;
      try { take(await api.bizPost('team/get')); if (was && !st.view?.busy) st.msg = ''; } catch { /* try again next time */ }
      if (!typing) api.render(); else watch(api);
    }, 3000);
  }

  async function act(api, name, body, { ok = '', busy = '' } = {}) {
    st.msg = ''; st.busy = busy; if (busy) api.render();
    let out;
    try { out = await api.bizPost(`team/${name}`, body); } catch { out = { ok: false, kind: 'claude' }; }
    st.busy = '';
    take(out);
    st.ok = !!out.ok;
    st.msg = out.ok ? (typeof ok === 'function' ? ok(out) : ok) : errorFor(out, api);
    return out;
  }

  function form(esc) {
    const e = st.edit;
    return `
      <div class="lead-row agentform">
        <h3>${e.id ? `Change ${esc(cap(e.name))}` : 'New agent'}</h3>
        <div class="bizrow">
          <label class="fld"><span>Name</span><input data-a="name" maxlength="30" value="${esc(e.name)}" placeholder="For example: researcher"></label>
          <label class="fld"><span>Team (optional)</span><input data-a="team" maxlength="30" value="${esc(e.team || '')}" list="agentTeams" placeholder="For example: Marketing"><datalist id="agentTeams">${teamNames().map((t) => `<option value="${esc(t)}"></option>`).join('')}</datalist></label>
        </div>
        <div class="bizrow">
          <label class="fld grow"><span>What it’s for</span><input data-a="job" maxlength="140" value="${esc(e.job)}" placeholder="One line"></label>
        </div>
        <label class="fld"><span>Instructions it follows every time</span><textarea data-a="instructions" rows="7" maxlength="3000">${esc(e.instructions)}</textarea></label>
        <fieldset class="toolpick"><legend>What it may use</legend>
          ${TOOLS.map(([id, label, hint]) => `<label><input type="checkbox" data-tool="${id}"${e.tools.includes(id) ? ' checked' : ''}> ${label} <small>${hint}</small></label>`).join('')}
        </fieldset>
        <div class="btns"><button type="button" class="btn primary" data-act="ag-save">Save</button><button type="button" class="btn" data-act="ag-cancel">Cancel</button></div>
      </div>`;
  }

  const teamNames = () => [...new Set((st.view?.agents || []).map((a) => a.team).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  /** The agents under their teams; without any teams, one plain list. */
  function groups(agents, esc, busy) {
    const rows = (l) => `<div class="leadlist">${l.map((a) => agent(a, esc, busy)).join('')}</div>`;
    const names = teamNames();
    if (!names.length) return `<h3 class="qh">Your agents</h3>${rows(agents)}`;
    const alone = agents.filter((a) => !a.team);
    return names.map((t) => `<h3 class="qh">${esc(t)} team</h3>${rows(agents.filter((a) => a.team === t))}`).join('')
      + (alone.length ? `<h3 class="qh">Not in a team</h3>${rows(alone)}` : '');
  }

  function suggestion(s, esc) {
    const name = esc(cap(s.name));
    const title = { new: `New agent: ${name}`, change: `Change ${name}`, pause: `Pause ${name}` }[s.kind];
    const tools = (l) => esc(l.map((t) => TOOL_SHORT[t]).join(', ') || 'nothing extra');
    let body = '';
    if (s.kind === 'new') body = `<p>${esc(s.after.job)}. May use: ${tools(s.after.tools)}.</p><div class="swap"><div><b>Its instructions</b><p>${esc(s.after.instructions)}</p></div></div>`;
    if (s.kind === 'change') {
      body = `${s.after.instructions ? `<div class="swap"><div><b>Now</b><p>${esc(s.before?.instructions)}</p></div><div><b>Would become</b><p>${esc(s.after.instructions)}</p></div></div>` : ''}
        ${s.after.tools ? `<p>May use: ${tools(s.before?.tools || [])} <b>→</b> ${tools(s.after.tools)}</p>` : ''}
        ${s.moreAccess.length ? `<p class="note"><b>This gives it more access:</b> ${tools(s.moreAccess)}.</p>` : ''}`;
    }
    const yes = { new: 'Add this agent', change: 'Make this change', pause: 'Pause it' }[s.kind];
    return `
      <div class="lead-row waiting">
        <div class="lead-top"><div class="grow"><div><b>${title}</b></div>
          ${s.problem ? `<div>${esc(s.problem)}</div>` : ''}${s.evidence ? `<div class="foot">${esc(s.evidence)}</div>` : ''}</div></div>
        ${body}
        ${s.stale ? '<p class="note">This agent has changed since. Run the review again for a fresh suggestion.</p>' : ''}
        <div class="btns">${s.stale ? '' : `<button type="button" class="btn primary" data-act="sg-yes" data-id="${esc(s.id)}">${yes}</button>`}
          <button type="button" class="btn" data-act="sg-no" data-id="${esc(s.id)}">No thanks</button></div>
      </div>`;
  }

  function run(r, esc, busy) {
    const c = r.check;
    const bad = c && (c.wrong.length || c.notFound.length);
    return `<li>
      <div class="lead-top"><div class="grow"><div>${esc(r.title)} <span class="tag ${r.state === 'done' ? (r.gap ? 'amber' : 'ok') : 'amber'}">${r.gap ? 'Something missing' : STATES[r.state] || 'Didn’t work'}</span></div>
        <div class="foot">${esc(day(r.at))}${r.dollars ? ` · about $${r.dollars.toFixed(2)}` : ''}</div>
        ${r.gap ? `<div class="foot">Missing: ${esc(r.gap)}</div>` : ''}
        ${c ? `<div><span class="tag ${bad ? 'amber' : 'ok'} first">Fact check</span> ${esc(c.words)}</div>${bad ? `<ul class="privlist">${c.wrong.map((w) => `<li><b>Wrong:</b> ${esc(w)}</li>`).join('')}${c.notFound.map((w) => `<li><b>Not found:</b> ${esc(w)}</li>`).join('')}</ul>` : ''}` : ''}</div>
        ${r.resultId ? `<button type="button" class="btn xs" data-act="ag-open" data-id="${esc(r.resultId)}">Open</button>` : ''}
        ${r.resultId && !c && r.state === 'done' ? `<button type="button" class="btn xs" data-act="ag-check" data-id="${esc(r.resultId)}"${busy ? ' disabled' : ''}>Check its facts</button>` : ''}
      </div></li>`;
  }

  function agent(a, esc, busy) {
    if (st.edit?.id === a.id) return form(esc);
    const open = st.open === a.id;
    const id = esc(a.id);
    return `
      <div class="lead-row${a.paused ? ' waiting' : ''}">
        <div class="lead-top">
          <div class="grow"><div><b>${esc(cap(a.name))}</b>${a.paused ? ' <span class="tag amber">Paused</span>' : ''}</div><div>${esc(a.job)}</div>
            <div class="foot">May use: ${esc(a.tools.map((t) => TOOL_SHORT[t]).join(', ') || 'only what you hand it')}</div>
            ${a.paused && a.pausedWhy ? `<div class="foot">${esc(cap(a.pausedWhy))}</div>` : ''}</div>
          ${a.paused ? `<button type="button" class="btn xs" data-act="ag-resume" data-id="${id}">Start again</button>` : `<button type="button" class="btn xs" data-act="ag-brief" data-id="${id}"${busy ? ' disabled' : ''}>Give it a job</button>`}
          <button type="button" class="btn xs" data-act="ag-more" data-id="${id}" aria-expanded="${open}">${open ? 'Hide' : 'Details'}</button>
        </div>
        ${st.brief === a.id ? `<div class="lead-draft"><label class="fld"><span>What should it do?</span><textarea data-brief rows="3" maxlength="4000"></textarea></label>
          <div class="btns"><button type="button" class="btn primary" data-act="ag-run" data-id="${id}">Send it</button><button type="button" class="btn" data-act="ag-cancel">Cancel</button></div></div>` : ''}
        ${open ? `<div class="lead-draft">
          <div class="swap"><div><b>Instructions</b><p>${esc(a.instructions)}</p></div></div>
          ${a.runs.length ? `<b>Latest jobs</b><ul class="agentruns">${a.runs.map((r) => run(r, esc, busy)).join('')}</ul>` : '<p class="foot">No jobs yet.</p>'}
          <div class="btns"><button type="button" class="btn" data-act="ag-edit" data-id="${id}">Change</button>
            ${a.canUndo ? `<button type="button" class="btn" data-act="ag-undo" data-id="${id}" title="Undo ${esc(a.undoWhat)}">Undo last change</button>` : ''}
            ${a.paused ? '' : `<button type="button" class="btn" data-act="ag-pause" data-id="${id}">Pause</button>`}
            <span class="spacer"></span>
            ${st.removing === a.id ? `<span>Remove ${esc(cap(a.name))} for good?</span><button type="button" class="btn danger" data-act="ag-remove" data-id="${id}">Yes, remove</button><button type="button" class="btn" data-act="ag-keep">Keep it</button>` : `<button type="button" class="btn dangerq" data-act="ag-ask-remove" data-id="${id}">Remove…</button>`}</div>
        </div>` : ''}
      </div>`;
  }

  return {
    id: 'agents',
    label: 'Agents',
    async load(_s, api) { st.msg = ''; st.edit = null; st.brief = null; st.removing = null; take(await api.bizPost('team/get')); },
    after(_sheet, _s, api) { watch(api); },
    render(_s, api) {
      const { esc } = api;
      const v = st.view || { agents: [], suggestions: [] };
      const reviewing = v.reviewing || st.busy === 'review';
      const head = `
        <p class="lead">Your own team. Each agent keeps its instructions and can only use what you tick. Add one here, or just ask: “Jarvis, create an agent that…”. Jarvis’s own ideas wait for your okay.</p>
        <div class="btns">
          ${v.agents.length ? `<button type="button" class="btn primary" data-act="ag-review"${reviewing ? ' disabled' : ''}>${reviewing ? 'Reading their work…' : 'Review my agents'}</button>` : ''}
          <button type="button" class="btn" data-act="ag-new">New agent</button>
          ${v.busy ? '<span class="foot">An agent is working. Its card is on the main screen.</span>' : v.reviewedAt ? `<span class="foot">Last review ${esc(day(v.reviewedAt))}.</span>` : ''}
        </div>
        ${st.msg ? `<p class="${st.ok ? 'ok' : 'err'}" role="status">${esc(st.msg)}</p>` : ''}
        ${st.edit && !st.edit.id ? form(esc) : ''}`;
      const ideas = v.suggestions.length ? `<h3 class="qh">Waiting for your okay (${v.suggestions.length})</h3><div class="leadlist">${v.suggestions.map((s) => suggestion(s, esc)).join('')}</div>` : '';
      const team = v.agents.length
        ? groups(v.agents, esc, v.busy)
        : st.edit ? '' : `<div class="mempty"><h3>No agents yet</h3><div>Start with three ready-made ones: a researcher, a writer and an analyst. You can change or remove them.</div><div class="btns"><button type="button" class="btn primary" data-act="ag-starters">Add the starter team</button></div></div>`;
      return `<div class="agentspage">${head}${ideas}${team}</div>`;
    },
    async onAct(name, b, _s, api) {
      const id = b.dataset.id;
      const q = (s) => api.sheet().querySelector(s);
      const focus = (s) => q(s)?.focus();
      const agents = st.view?.agents || [];
      if (name === 'ag-new') { st.edit = { name: '', team: '', job: '', instructions: '', tools: ['web'] }; st.brief = null; st.msg = ''; api.render(); focus('[data-a="name"]'); return; }
      if (name === 'ag-edit') { const a = agents.find((x) => x.id === id); if (a) st.edit = { ...a, tools: [...a.tools] }; st.brief = null; st.msg = ''; api.render(); focus('[data-a="name"]'); return; }
      if (name === 'ag-cancel') { st.edit = null; st.brief = null; st.msg = ''; api.render(); return; }
      if (name === 'ag-more') { st.open = st.open === id ? null : id; st.removing = null; api.render(); focus(`[data-act="ag-more"][data-id="${CSS.escape(id)}"]`); return; }
      if (name === 'ag-brief') { st.brief = id; st.edit = null; st.msg = ''; api.render(); focus('[data-brief]'); return; }
      if (name === 'ag-ask-remove') { st.removing = id; api.render(); focus('[data-act="ag-keep"]'); return; }
      if (name === 'ag-keep') { st.removing = null; api.render(); return; }
      if (name === 'ag-save') {
        const val = (k) => q(`[data-a="${k}"]`)?.value ?? '';
        const agentNow = { id: st.edit?.id, name: val('name'), team: val('team'), job: val('job'), instructions: val('instructions'), tools: [...api.sheet().querySelectorAll('[data-tool]:checked')].map((x) => x.dataset.tool) };
        st.edit = agentNow;                       // what was typed stays if it can't be saved
        const out = await act(api, 'save', { agent: agentNow }, { ok: 'Saved.' });
        if (out.ok) st.edit = null;
      } else if (name === 'ag-run') {
        const brief = q('[data-brief]')?.value ?? '';
        const out = await act(api, 'run', { id, brief, sessionId: sessionId() }, { ok: (o) => o.line });
        if (out.ok) st.brief = null; else { api.render(); if (q('[data-brief]')) q('[data-brief]').value = brief; return; }
      } else if (name === 'ag-check') await act(api, 'check', { result: id, sessionId: sessionId() }, { ok: 'A separate fact checker is on it. What it finds shows here.' });
      else if (name === 'ag-review') {
        await act(api, 'review', {}, { busy: 'review', ok: (o) => `${o.summary || 'Review finished.'}${o.suggestions?.length ? '' : ' Nothing to change.'}` });
      } else if (name === 'ag-open') {
        const out = await api.bizPost('team/open', { result: id });
        st.ok = out.ok; st.msg = out.ok ? '' : 'Jarvis couldn’t open that result.';
      } else {
        const plain = { 'ag-starters': ['starters', 'Your starter team is ready.'], 'ag-pause': ['pause', 'Paused. It won’t be sent on any job.'], 'ag-resume': ['resume', 'It’s ready to work again.'], 'ag-undo': ['undo', 'Put back to how it was.'], 'ag-remove': ['remove', 'Removed.'], 'sg-yes': ['approve', 'Done.'], 'sg-no': ['decline', 'OK, nothing was changed.'] }[name];
        if (!plain) return;
        await act(api, plain[0], { id }, { ok: plain[1] });
        st.removing = null;
      }
      api.render();
    },
  };
}
