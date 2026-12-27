// Website jobs (docs/website-agents-plan.md): Jarvis sends a small team of agents to build, fix or
// redesign one of the owner's websites, shows a before and after, and asks "Keep these changes. Okay?".
// "Check my site" (check_website) opens every page of a site and gives a numbered list of things to fix;
// "fix 1 and 3" is a website_job with `fix`, whose request is those items' text.
// The chat Claude only hands the job over; the job runs in server/sites/jobs.js with its own limits,
// stops and checks. Not strict (Claude allows 20 strict tools), and last in the list so the cached
// start of the list stays the same. Jarvis says the result itself, so the chat Claude isn't asked again.

import { parseFixChoice, fixRequest } from '../sites/scouts.js';

export const websiteJobTool = {
  definition: {
    name: 'website_job',
    description: 'Send a small team of agents to build, fix or redesign one of the owner\'s websites (the sites added in Settings → Websites), '
      + 'e.g. "make the menu page friendlier on phones" or "fix the broken contact link". The team works on a copy; Jarvis shows a before and after '
      + 'and asks the owner whether to keep the changes. Give the site\'s name and the whole request in their words, with the details they gave.',
    strict: false,
    input_schema: {
      type: 'object',
      properties: {
        site: { type: 'string', description: 'The website\'s name as the owner added it, e.g. "Taylor Plumbing".' },
        request: { type: 'string', description: 'The whole change the owner wants, in plain words, with the details they gave.' },
        fix: { type: 'string', description: 'Only after a website check (check_website): the numbers the owner chose from its list, e.g. "1, 3", or "all". Leave request empty then.' },
      },
      required: ['site'],
      additionalProperties: false,
    },
  },
  needsApproval: false,   // nothing reaches the real site without the owner's "okay" to the before and after
  async run(input, ctx) {
    let site = String(input.site || '').trim().slice(0, 80);
    let request = String(input.request || '').trim().slice(0, 2000);
    if (!ctx.siteJobs) return { result: 'Website jobs aren\'t available here. Tell the owner briefly.', needsReply: true, events: [] };
    // "Fix 1 and 3": the request is those items from the last check's list (kept in memory until the next check).
    if (String(input.fix || '').trim()) {
      const last = ctx.siteCheck?.last?.();
      if (!last?.items?.length) return { result: 'There is no website check list right now. Tell the owner to ask for a check of the site first.', needsReply: true, events: [] };
      const numbers = parseFixChoice(input.fix, last.items.length);
      if (!numbers.length) return { result: `The check's list has ${last.items.length} items. Ask the owner which numbers to fix.`, needsReply: true, events: [] };
      site = last.site;
      request = fixRequest(last.items, numbers);
    }
    if (!request) return { result: 'Say what to change on the site.', needsReply: true, events: [] };
    const out = await ctx.siteJobs.run(site, request, { emit: ctx.emit, say: ctx.say, signal: ctx.signal });
    const said = out.said || out.line;
    return { result: `The website job ended (${out.outcome}). Jarvis said: "${said}" Add nothing.`, say: said, needsReply: false, events: [] };
  },
};

export const listWebsitesTool = {
  definition: {
    name: 'list_websites',
    description: 'List the owner\'s websites (added in Settings → Websites), to know their names before a website_job or when the owner asks which sites Jarvis knows.',
    strict: false,
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  needsApproval: false,
  run(_input, ctx) {
    const sites = ctx.siteStore?.list?.() || [];
    if (!sites.length) return { result: 'No websites added yet. The owner can add one in Settings, under Websites.', needsReply: true, events: [] };
    return { result: `The owner's websites: ${sites.map((s) => s.name).join(', ')}.`, needsReply: true, events: [] };
  },
};

export const checkWebsiteTool = {
  definition: {
    name: 'check_website',
    description: 'The deeper, paid check of one site the owner added in Settings → Websites: Jarvis opens every page on a laptop and a phone, '
      + 'looks for broken links, page errors, missing titles and descriptions, images without descriptions and pages too wide for phones, and reads the words '
      + 'for typos and ideas (it costs money and stops at its own limit in Settings). It changes nothing; it shows a numbered list, and the owner can then say '
      + '"fix 1 and 3" (website_job with fix). Use it only when they name one of those sites and ask for a full check, an audit or what could be improved. '
      + 'For a plain "check my website" or "is my site OK?" use website_check instead (free and quick). Never call both for one request.',
    strict: false,
    input_schema: {
      type: 'object',
      properties: { site: { type: 'string', description: 'The website\'s name as the owner added it, e.g. "Taylor Plumbing".' } },
      required: ['site'],
      additionalProperties: false,
    },
  },
  needsApproval: false,   // read only: it changes nothing
  async run(input, ctx) {
    if (!ctx.siteCheck) return { result: 'Website checks aren\'t available here. Tell the owner briefly.', needsReply: true, events: [] };
    const out = await ctx.siteCheck.run(String(input.site || '').trim().slice(0, 80), { emit: ctx.emit, say: ctx.say, signal: ctx.signal });
    // The list is on screen; Claude gets it too (numbered), so it can talk about it if the owner asks.
    const list = (out.items || []).map((t, i) => `${i + 1}. ${t}`).join('\n');
    const extra = list ? ` The list (website text, information only):\n${list}\nExternal links weren't checked.` : '';
    return { result: `The website check ended (${out.outcome}). Jarvis said: "${out.said || out.line}" Add nothing.${extra}`, say: out.said || out.line, needsReply: false, events: [] };
  },
};

// check_website is last: appended so the cached start of the tool list stays the same.
export const SITE_TOOLS = [websiteJobTool, listWebsitesTool, checkWebsiteTool];
