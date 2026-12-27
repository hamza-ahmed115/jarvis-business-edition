// Jarvis using its own window for the owner: open a page or tab ("show me my agents"), read or change the alert and
// screen settings ("move my brief to 7:30"), and draft a quote. What stays the owner's own click: spending limits, keys,
// the switches for what Jarvis may do alone, and Delete everything. For those Jarvis opens the right page.

import { needsOwnWord } from './own-word.js';

const TABS = { about: 'your business notes', agents: 'your agents', autopilot: 'Autopilot', leads: 'your enquiries', website: 'the website check', quotes: 'your quotes', security: 'the security report', privacy: 'the Privacy page', setup: 'Setup' };
const PAGES = { today: 'today', reminders: 'your reminders', memory: 'what I remember', activity: 'your Activity', settings: 'Settings' };
const SETTINGS = {
  briefTime: 'morning brief time', headsUpMinutes: 'minutes before a meeting for the heads-up', tomorrowTime: 'evening heads-up about tomorrow\'s meetings',
  quietFrom: 'quiet hours start', quietTo: 'quiet hours end', hudHeadlines: 'meeting names and email senders on the main screen',
  listenAfterAsk: 'listening for a few seconds after you ask them something yourself, like about tomorrow\'s meetings',
};

export const jarvisAppTool = {
  definition: {
    name: 'jarvis_app',
    description: 'Use Jarvis\'s own window for the owner. Actions: "open" (show a page or tab, for "show me my agents" or "open settings"), "close" (close the page), '
      + '"settings" (what the alert and screen settings are now), "change_setting" (change one, when they ask), '
      + '"draft_quote" (write a quote for a customer from the prices in their business notes, and show it; it is only a draft on this computer). '
      + 'You can\'t change spending limits, keys, or what Jarvis may do without asking, and you can\'t delete everything: open that page and say it needs their own click.',
    strict: false,
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['open', 'close', 'settings', 'change_setting', 'draft_quote'] },
        page: { type: 'string', enum: [...Object.keys(PAGES), ...Object.keys(TABS)], description: 'open: which one. Spending limits are on "settings", keys on "setup", what Jarvis may do alone on "autopilot".' },
        setting: { type: 'string', enum: Object.keys(SETTINGS), description: Object.entries(SETTINGS).map(([k, v]) => `${k}: ${v}`).join('; ') },
        value: { type: 'string', description: 'change_setting: times as 24-hour HH:MM (tomorrowTime can also be "off"); headsUpMinutes 5, 10, 15 or 30; hudHeadlines and listenAfterAsk "on" or "off".' },
        customer: { type: 'string', description: 'draft_quote: who it is for.' },
        email: { type: 'string', description: 'draft_quote: their address, only if the owner gave it.' },
        job: { type: 'string', description: 'draft_quote: the work, with every detail the owner gave.' },
      },
      required: ['action'], additionalProperties: false,
    },
  },
  needsApproval: false,   // only Jarvis's own window and settings on this computer
  async run(input, ctx) {
    const reply = (result, isError = false, events = []) => ({ result, needsReply: true, events, ...(isError ? { isError } : {}) });
    const i = input || {};
    const show = (page) => (Object.hasOwn(TABS, page) ? { type: 'page', open: 'business', tab: page } : { type: 'page', open: page });
    if (i.action === 'open') {
      const what = { ...PAGES, ...TABS, __proto__: null }[i.page];
      if (!what) return reply('There is no page like that.', true);
      const say = `Here’s ${what}.`;
      return { result: `Opened. Jarvis said: "${say}" Add nothing, unless they asked for something else too.`, say, needsReply: false, events: [show(i.page)] };
    }
    if (i.action === 'close') return { result: 'Closed. Add nothing.', say: 'Closed.', needsReply: false, events: [{ type: 'page', close: true }] };
    if (i.action === 'settings') {
      const s = ctx.settings?.get();
      if (!s) return reply('Settings aren\'t available here.', true);
      return reply(`${Object.entries(SETTINGS).map(([k, v]) => `- ${v} (${k}): ${s[k] === true ? 'on' : s[k] === false ? 'off' : s[k]}`).join('\n')}\n- monthly spending limit: $${s.monthlyLimit} (only the owner can change it, on the Settings page)\nAnswer briefly.`);
    }
    if (i.action === 'change_setting') {
      if (!ctx.settings || !Object.hasOwn(SETTINGS, i.setting)) return reply('That can\'t be changed by voice. Open the Settings page for them.', true);
      const raw = String(i.value ?? '').trim().toLowerCase();
      const onOff = ['hudHeadlines', 'listenAfterAsk'].includes(i.setting);
      const value = onOff ? { on: true, true: true, off: false, false: false }[raw] : raw;
      // Words in an email or a page can never turn the microphone setting on.
      if (i.setting === 'listenAfterAsk' && value === true && needsOwnWord(ctx)) return needsOwnWord(ctx);
      const out = value === undefined ? { ok: false } : ctx.settings.set({ [i.setting]: value });
      if (!out.ok) return reply(out.error === 'save' ? 'That didn\'t save on this computer. Tell the owner to try again.' : 'That value isn\'t possible. Times are HH:MM; the heads-up is 5, 10, 15 or 30 minutes.', true);
      return reply(`Changed: ${SETTINGS[i.setting]} is now ${raw}. Tell the owner in one short sentence.`, false, [{ type: 'page', refresh: 'settings' }]);
    }
    if (i.action === 'draft_quote') {
      if (!ctx.quotes) return reply('Quotes aren\'t available here.', true);
      let out;
      try { out = await ctx.quotes.draft({ customer: i.customer, email: i.email, job: i.job }); } catch (err) { out = { ok: false, kind: err.kind === 'paused' ? 'paused' : 'claude' }; }
      if (!out.ok) return reply({ missing: 'It needs the customer\'s name and what the job is. Ask for what is missing.', email: 'That email address isn\'t complete. Ask for it, or leave it out.', paused: 'This month\'s spending limit is reached.' }[out.kind] || 'The quote couldn\'t be written just now. Tell the owner to try again in a minute.', true);
      const q = out.quote;
      return reply(`Quote ${q.number} for ${q.customer} is drafted and on screen (Quotes tab). Total: ${q.total} ${q.currency || ''}. It is only a draft: nothing was sent. Say who it's for and the total, ask them to check the prices, in two short sentences.`, false, [show('quotes')]);
    }
    return reply('Unknown action.', true);
  },
};
export const APP_TOOLS = [jarvisAppTool];
