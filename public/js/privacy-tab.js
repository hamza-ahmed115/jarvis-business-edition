// The Privacy tab on the Business page (Feature 8): where the business's data lives and where it
// goes, in plain words, and "Delete everything" behind a clear "are you sure" card.

export const DELETES = [
  'What Jarvis remembers and your past conversations',
  'Reminders and the Activity record',
  'Your About your business page, and your name and business name',
  'Enquiries found, follow-ups and their draft emails',
  'Quotes and website reports',
  'Files you added, Jarvis’s copies of your websites, your saved agents and their results, what you set on the Autopilot tab, and sign-ins in Jarvis’s own browser',
  'Jarvis’s own logs',
];
export const KEEPS = 'Your keys, your settings (like quiet hours and the spending limit) and this month’s spending total, so the limit keeps protecting you.';

export function createPrivacyTab() {
  const st = { confirming: false, busy: false, msg: '' };
  return {
    id: 'privacy',
    label: 'Privacy',
    render(_s, api) {
      const { esc } = api;
      if (st.confirming) {
        return `
          <div class="dangercard" role="alertdialog" aria-labelledby="delh" aria-describedby="deld">
            <h3 id="delh">Delete everything Jarvis keeps about your business?</h3>
            <div id="deld">
              <p>This deletes, from this computer:</p>
              <ul>${DELETES.map((d) => `<li>${esc(d)}</li>`).join('')}</ul>
              <p><b>It stays:</b> ${esc(KEEPS)}</p>
              <p>Nothing in your Google account (emails, calendar, Drive files) or on your website is touched.</p>
              <p><b>This can’t be undone.</b></p>
            </div>
            ${st.msg ? `<p class="err" role="status">${esc(st.msg)}</p>` : ''}
            <div class="btns">
              <button type="button" class="btn danger" data-act="del-yes"${st.busy ? ' disabled' : ''}>${st.busy ? 'Deleting…' : 'Yes, delete everything'}</button>
              <button type="button" class="btn primary" data-act="del-no"${st.busy ? ' disabled' : ''}>Keep everything</button>
            </div>
          </div>`;
      }
      return `
        <h3 class="qh">Where your information stays</h3>
        <p>Everything Jarvis keeps is in one folder on this computer: what it remembers, past conversations, files you added, reminders, the Activity record, your About page, enquiries, quotes, website reports, Jarvis’s copies of your websites, your saved agents and their results, follow-ups, and what you set on the Autopilot tab. Your keys are in a settings file on this computer and are never shown in this window.</p>
        <h3 class="qh">What goes out, and to whom</h3>
        <ul class="privlist">
          <li><b>Claude (Anthropic)</b> writes Jarvis’s answers. With each message it gets what you say or type, what Jarvis remembers and your About page. To find and answer enquiries it gets each email’s sender, subject and preview, and the text of an enquiry you ask it to reply to. Documents you add to the About page go to it once, to write the draft. Only the parts of your added files that a question needs go to it. Tasks you ask for in Jarvis’s own browser window send it screenshots of that window; agents you send get their instructions, their brief and what they read; a review of your agents sends it their instructions and latest results. Checking for follow-ups sends it who you emailed, the subject and preview, and your last email when it writes the draft. The Autopilot tab’s buttons send it your recent requests, Jarvis’s answers and your past approval cards. A website job sends it that website’s code.</li>
          <li><b>Google</b>: Jarvis reads your calendar and email through your own Google sign-in. It only sends an email, changes your calendar or saves to Drive after you approve a card.</li>
          <li><b>ElevenLabs</b> (only if you added its key) gets the words Jarvis speaks, to make the voice. <b>Deepgram</b> (only if you added its key) hears you while you talk to Jarvis, and for a few seconds after Jarvis asks you something (Settings, “Listen after asking”).</li>
          <li><b>Your website</b>: Jarvis reads its public pages, like any visitor, and looks up its renewal date in the public domain register. It never changes the website or fills in its forms.</li>
        </ul>
        <p>Nothing is sent to the person who made Jarvis.</p>
        <h3 class="qh">Delete everything</h3>
        <p>Wipes what Jarvis keeps on this computer. You’ll be asked to confirm first.</p>
        ${st.msg ? `<p class="ok" role="status">${esc(st.msg)}</p>` : ''}
        <div class="btns"><button type="button" class="btn dangerq" data-act="del-ask">Delete everything…</button></div>`;
    },
    async onAct(act, _b, _s, api) {
      if (act === 'del-ask') { st.confirming = true; st.msg = ''; api.render(); api.sheet().querySelector('[data-act="del-no"]')?.focus(); return; }
      if (act === 'del-no') { st.confirming = false; st.msg = 'Nothing was deleted.'; api.render(); return; }
      if (act === 'del-yes') {
        st.busy = true; api.render();
        const out = await api.bizPost('privacy/delete-all', { confirm: 'delete everything' });
        st.busy = false;
        if (out.ok) {
          // Start afresh: the window reloads into the setup screen.
          location.reload();
          return;
        }
        st.msg = out.kind === 'partly' ? 'Some files couldn’t be deleted. Close Jarvis, open it again and try once more.' : api.writeError(out.kind);
        api.render();
      }
    },
  };
}
