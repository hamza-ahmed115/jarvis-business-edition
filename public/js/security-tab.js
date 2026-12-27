// The Security tab on the Business page: what Jarvis can reach and which protections are on. The server tries the
// guards each time this opens (server/business/security.js); nothing is sent anywhere and it costs nothing.

const MARKS = { ok: ['✓', 'On'], warn: ['!', 'Look at this'], info: ['·', ''] };

export function createSecurityTab() {
  const st = { report: null, failed: false };
  return {
    id: 'security',
    label: 'Security',
    async load(_s, api) {
      st.report = null; st.failed = false;
      const out = await api.bizPost('security/get');
      if (out.ok) st.report = out; else st.failed = true;
    },
    render(_s, api) {
      const { esc } = api;
      if (!st.report) return `<p class="err" role="status">${st.failed ? 'Jarvis couldn’t run the check. Close this page and try again.' : 'Checking…'}</p>`;
      const groups = [...new Set(st.report.items.map((i) => i.group))];
      return `
        <p class="lead">What Jarvis can reach, and what stops it going too far. Checked just now, on this computer.</p>
        <p class="note" role="status"><b>${esc(st.report.summary)}</b></p>
        ${groups.map((g) => `<h3 class="qh">${esc(g)}</h3><ul class="webrep">${st.report.items.filter((i) => i.group === g).map((i) => `
          <li class="${i.status}"><span class="mk" aria-hidden="true">${MARKS[i.status][0]}</span><div><b>${esc(i.title)}</b>${i.status === 'info' ? '' : `<span class="tag ${i.status === 'ok' ? 'ok' : 'amber'}">${MARKS[i.status][1]}</span>`}
            <div>${esc(i.says)}</div>${i.fix || i.go ? `<div class="fix">${esc(i.fix || '')} ${i.go ? `<button type="button" class="linkish" data-tab="${esc(i.go)}">Open ${{ agents: 'Agents', autopilot: 'Autopilot' }[i.go] || 'Setup'}</button>` : ''}</div>` : ''}</div></li>`).join('')}</ul>`).join('')}
        <div class="btns"><button type="button" class="btn" data-act="sec-again">Check again</button></div>`;
    },
    async onAct(act, _b, s, api) { if (act === 'sec-again') { await this.load(s, api); api.render(); } },
  };
}
