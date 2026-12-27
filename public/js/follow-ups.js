// The Follow-ups part of the Leads tab: people the owner emailed who went quiet. Jarvis shows who is fine to chase and who
// it is holding back, with the reason. "Send…" checks them again and puts up the usual approval card; nothing goes by itself.

const ERRORS = {
  held: 'Something changed since the last check, so Jarvis is holding this one back. The reason is shown below.',
  empty: 'Write the email first.', gone: 'That person is no longer in the list.', card: 'Jarvis couldn’t prepare that email. Try again, or write from Gmail.',
  save: 'That didn’t save on this computer. Try again.',
};
const ago = (ms) => { const d = Math.max(1, Math.round((Date.now() - ms) / 86_400_000)); return `${d} day${d === 1 ? '' : 's'} ago`; };

export function createFollowUps({ sessionId, onCards, googleErrors }) {
  const st = { view: null, busy: '', msg: '', ok: false, open: null, showHeld: false };
  const take = (out) => { if (Array.isArray(out.ready)) st.view = out; };
  async function act(api, name, body, busy = '') {
    st.msg = ''; st.busy = busy; if (busy) api.render();
    let out;
    try { out = await api.bizPost(`follow/${name}`, body); } catch { out = { ok: false, kind: 'claude' }; }
    st.busy = ''; take(out); st.ok = !!out.ok;
    if (!out.ok) st.msg = ERRORS[out.kind] || googleErrors[out.kind] || api.writeError(out.kind);
    return out;
  }

  return {
    async load(api) { st.msg = ''; take(await api.bizPost('follow/list')); },
    render({ esc }) {
      const v = st.view || { ready: [], held: [], never: [] };
      const checking = st.busy === 'check' || v.checking;
      const top = (p, right) => `<div class="lead-top"><div class="grow"><div><b>${esc(p.name || p.address)}</b></div><div>${esc(p.about || p.subject)}</div><div class="foot">You wrote ${esc(ago(p.sentAt))}</div>${p.held.map((h) => `<div>${esc(h)}</div>`).join('')}</div>${right}</div>`;
      const ready = v.ready.map((p) => {
        const id = esc(p.id);
        const open = st.open === p.id;
        return `<div class="lead-row">${top(p, `<button type="button" class="btn xs" data-act="fu-open" data-id="${id}" aria-expanded="${open}">${open ? 'Hide' : p.draft ? 'See email' : 'Write a follow-up'}</button>`)}
          ${open ? `<div class="lead-draft">${st.busy === p.id ? '<p class="note" role="status">Writing it in your voice…</p>' : ''}
            <label class="fld"><span>Follow-up to ${esc(p.address)}</span><textarea data-follow="${id}" rows="7" maxlength="3000">${esc(p.draft)}</textarea></label>
            <div class="btns"><button type="button" class="btn primary" data-act="fu-send" data-id="${id}"${st.busy ? ' disabled' : ''}>${st.busy === 'send' ? 'Checking them again…' : 'Send…'}</button>
              <button type="button" class="btn" data-act="fu-draft" data-id="${id}"${st.busy ? ' disabled' : ''}>Write it again</button><span class="spacer"></span>
              <button type="button" class="btn dangerq" data-act="fu-never" data-id="${id}">Never follow up with them</button></div></div>` : ''}</div>`;
      }).join('');
      const held = v.held.length ? `<button type="button" class="linkish" data-act="fu-held" aria-expanded="${st.showHeld}">${st.showHeld ? 'Hide' : 'Show'} the ${v.held.length} Jarvis is holding back</button>
        ${st.showHeld ? `<div class="leadlist">${v.held.map((p) => `<div class="lead-row waiting">${top(p, '')}</div>`).join('')}</div>` : ''}` : '';
      const never = v.never.length && st.showHeld ? `<p class="foot">Never follow up: ${v.never.map((a) => `${esc(a)} <button type="button" class="linkish" data-act="fu-allow" data-id="${esc(a)}">allow again</button>`).join(', ')}</p>` : '';
      return `<h3 class="qh">Follow-ups</h3>
        <p>People you emailed who haven’t answered for three days. Jarvis holds back anyone who replied, booked a meeting, said no or has been chased enough.</p>
        <div class="btns"><button type="button" class="btn" data-act="fu-check"${checking ? ' disabled' : ''}>${checking ? 'Checking each person…' : v.checkedAt ? 'Check again' : 'Find follow-ups'}</button></div>
        ${st.msg ? `<p class="${st.ok ? 'ok' : 'err'}" role="status">${esc(st.msg)}</p>` : ''}
        ${v.checkedAt && !v.ready.length && !checking ? '<p class="foot">Nobody needs a follow-up right now.</p>' : ''}
        ${ready ? `<div class="leadlist">${ready}</div>` : ''}${held}${never}`;
    },
    /** True when the click was one of ours. */
    async onAct(name, b, api) {
      if (!name.startsWith('fu-')) return false;
      const id = b.dataset.id;
      const text = () => api.sheet().querySelector('textarea[data-follow]')?.value ?? '';
      if (name === 'fu-held') st.showHeld = !st.showHeld;
      else if (name === 'fu-check') { st.open = null; await act(api, 'check', {}, 'check'); }
      else if (name === 'fu-allow') await act(api, 'allow', { address: id });
      else if (name === 'fu-never') { await act(api, 'never', { id }); st.open = null; }
      else if (name === 'fu-open') {
        if (st.open === id) { await act(api, 'save', { id, text: text() }); st.open = null; } else {
          st.open = id; api.render();
          if (!st.view.ready.find((p) => p.id === id)?.draft) await act(api, 'draft', { id }, id);
        }
      } else if (name === 'fu-draft') await act(api, 'draft', { id }, id);
      else if (name === 'fu-send') {
        const body = text();
        await act(api, 'save', { id, text: body });            // what was typed stays while the checks run
        const out = await act(api, 'send', { id, text: body, sessionId: sessionId() }, 'send');
        if (out.ok) { api.close(); onCards(out.actions); return true; }
      }
      api.render();
      return true;
    },
  };
}
