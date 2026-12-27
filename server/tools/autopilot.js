// "What's waiting for me?", "anyone to follow up with?", "what are you doing for me this week?" by voice. Reads and
// reports, sets up jobs at
// set times when the owner asks, and puts a follow-up on the usual approval card. The switches that let Jarvis do things
// without asking stay the owner's own click on the Business page.

import { markEmail } from './google.js';
import { needsOwnWord } from './own-word.js';

const PAGE = 'the Business page, Autopilot tab';
const FRESH_MS = 30 * 60_000;

export const autopilotTool = {
  definition: {
    name: 'autopilot',
    description: 'What is held up or running by itself. Actions: "waiting" (what is waiting for the owner and how often Jarvis had to ask them, for "what\'s slowing me down?"), '
      + '"follow_ups" (people the owner emailed who went quiet, with who Jarvis is holding back and why, for "who should I chase?"), '
      + '"follow_up" (write to one of those people: puts an approval card up, nothing goes without the owner\'s yes), "never_follow_up" (the owner doesn\'t want that person chased), '
      + '"ahead" (jobs agents do at set times), "add_job" (a saved agent does a job at a set time, for "every Monday at 8, have the researcher..."), "change_job", "stop_job", "start_job", "remove_job", '
      + '"decides" (how well Jarvis predicts the owner\'s decisions, and what it may decide alone). '
      + 'Set-time jobs only when the owner asks for one in their own words. You can\'t switch on the things Jarvis may do alone: open that page for them with jarvis_app.',
    input_schema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['waiting', 'follow_ups', 'follow_up', 'never_follow_up', 'ahead', 'add_job', 'change_job', 'stop_job', 'start_job', 'remove_job', 'decides'] },
        person: { type: 'string', description: 'follow_up, never_follow_up: their name or address, from follow_ups.' },
        text: { type: 'string', description: 'follow_up: the email, only when the owner said what to write. Leave out and Jarvis drafts it.' },
        job: { type: 'string', description: 'The set-time job: its title (a few words for a new one, the existing title otherwise).' },
        agent: { type: 'string', description: 'add_job, change_job: which saved agent does it.' },
        brief: { type: 'string', description: 'add_job, change_job: complete instructions for that agent.' },
        days: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 }, description: 'add_job, change_job: 0 is Sunday to 6 is Saturday.' },
        time: { type: 'string', description: 'add_job, change_job: 24-hour HH:MM.' },
      },
      required: ['action'], additionalProperties: false,
    },
    strict: false,
  },
  needsApproval: false,
  async run(input, ctx) {
    const reply = (result, isError = false, outside = false) => ({ result, needsReply: true, events: [], ...(isError ? { isError } : {}), ...(outside ? { outside } : {}) });
    const auto = ctx.autopilot;
    if (!auto) return reply('That isn\'t available here.', true);
    const i = input || {};
    const page = [{ type: 'page', refresh: 'autopilot' }];
    const person = (list) => {
      const w = String(i.person || '').toLowerCase().trim();
      const exact = list.filter((p) => p.address.toLowerCase() === w || String(p.name).toLowerCase() === w);
      return exact.length ? exact : w.length > 1 ? list.filter((p) => String(p.name).toLowerCase().split(/\s+/).includes(w)) : [];
    };
    const job = () => {
      const w = String(i.job || '').toLowerCase().trim();
      const jobs = auto.ahead.view().jobs;
      const exact = jobs.filter((j) => j.title.toLowerCase() === w);
      return exact.length ? exact : w ? jobs.filter((j) => j.title.toLowerCase().includes(w)) : [];
    };
    const whichJob = (n) => reply(`${n ? 'More than one job fits' : 'No set-time job has that title'}. Jobs: ${auto.ahead.view().jobs.map((j) => j.title).join('; ') || 'none'}. Ask which one if you can't tell.`, true);
    const jobDone = (out, text) => (out.ok ? { ...reply(`${text} Tell the owner in one or two short sentences.`), events: page } : reply({
      missing: `Not saved: it needs a valid ${out.problem}.${out.problem === 'agent' ? ` Saved agents: ${(ctx.team?.access() || []).map((a) => a.name).join(', ') || 'none; make one first with agent_team'}.` : ''}`,
      full: 'Jarvis can keep 10 set-time jobs. Tell the owner to remove one first.',
    }[out.kind] || 'That didn\'t save. Tell the owner to try again.', true));
    if (['add_job', 'change_job', 'start_job', 'remove_job'].includes(i.action)) { const wait = needsOwnWord(ctx); if (wait) return wait; }
    switch (i.action) {
      case 'add_job': {
        const out = auto.ahead.save({ title: i.job, agent: i.agent, brief: i.brief, days: i.days, time: i.time }, { asked: true });
        return jobDone(out, `Set up: "${out.title}", by the ${out.agent} agent, ${out.when}. It only runs while Jarvis is running, costs up to about 50 cents each time, and the result waits for them.`);
      }
      case 'change_job': {
        const found = job();
        if (found.length !== 1) return whichJob(found.length);
        const [j] = found;
        const out = auto.ahead.save({ id: j.id, title: j.title, agent: i.agent || j.agentId, brief: i.brief || j.brief, days: i.days?.length ? i.days : j.days, time: i.time || j.time }, { asked: true });
        return jobDone(out, `Changed: "${j.title}", by the ${out.agent} agent, ${out.when}.`);
      }
      case 'stop_job': case 'start_job': case 'remove_job': {
        const found = job();
        if (found.length !== 1) return whichJob(found.length);
        const [j] = found;
        const out = i.action === 'remove_job' ? auto.ahead.remove(j.id) : auto.ahead.toggle(j.id, i.action === 'start_job');
        return jobDone(out, `"${j.title}" ${{ stop_job: 'won\'t run until they ask to start it again', start_job: 'will run at its set times again', remove_job: 'is removed' }[i.action]}.`);
      }
      case 'follow_up': case 'never_follow_up': {
        const v = auto.followups.view();
        const found = person([...v.ready, ...v.held]);
        if (found.length !== 1) return reply(found.length ? `More than one person fits: ${found.map((p) => p.address).join(', ')}. Ask which one.` : 'They are not on the follow-up list. Use "follow_ups" to look, or propose_email for an ordinary email.', true);
        const [p] = found;
        if (i.action === 'never_follow_up') {
          const out = auto.followups.never(p.id);
          return out.ok ? { ...reply(`Jarvis won't suggest chasing ${p.name || p.address} again. Tell the owner in one short sentence.`), outside: true } : reply('That didn\'t save. Tell the owner to try again.', true);
        }
        if (p.held.length) return { ...reply(`Holding back from writing to ${p.name || p.address}: ${p.held[0]} Tell the owner that in one sentence. Nothing was written.`), outside: true };
        const failed = (kind) => ({ ...reply({ held: 'Something has changed, so Jarvis is holding back from writing to them. Look at follow_ups for the reason and tell the owner.', paused: 'This month\'s spending limit is reached.', card: 'The approval card couldn\'t be put up. Tell the owner to try from the Business page, Leads tab.' }[kind] || `The checks couldn't be done${String(kind).startsWith('google') ? ' because Google didn\'t answer or needs signing in again' : ''}, so nothing was written. Tell the owner.`, true), outside: true });
        let text = String(i.text || '').trim() || p.draft;
        if (!text) {
          const made = await auto.followups.draft(p.id);
          if (!made.ok) return failed(made.kind);
          text = auto.followups.view().ready.find((x) => x.id === p.id)?.draft || '';
        }
        const out = await ctx.followUpCard(p.id, text);
        return out.ok ? { ...out.out, outside: true } : failed(out.kind);
      }
      case 'waiting': {
        const r = auto.report();
        const rows = [...r.waiting.map((w) => `- Waiting: ${w.what}${w.since ? `, the oldest for ${w.since}` : ''}`), ...r.kinds.map((k) => `- ${k.title}: asked ${k.asked} times in 30 days, ${k.yes} yes, ${k.no} no, ${k.missed} timed out${k.waitText ? `; usually answered in ${k.waitText}` : ''}`)];
        return reply(`${r.summary}\n${rows.join('\n')}\nSay the main point in two spoken sentences. Details are on ${PAGE}.`);
      }
      case 'follow_ups': {
        let v = auto.followups.view();
        if (!v.checkedAt || (ctx.now?.() ?? Date.now()) - v.checkedAt > FRESH_MS) {
          const out = await auto.followups.check();
          if (!out.ok) return reply(`Couldn't check for follow-ups just now${String(out.kind).startsWith('google') ? ': their Google sign-in needs attention' : ''}. Tell the owner in one sentence.`, true);
          v = auto.followups.view();
        }
        if (!v.ready.length && !v.held.length) return reply('Nobody needs a follow-up right now. Tell the owner in one sentence.');
        const who = (p) => `${p.name || p.address}: ${p.about || p.subject}`;
        return reply(`Follow-ups:\n${markEmail([...v.ready.map((p) => `- READY ${who(p)}`), ...v.held.map((p) => `- HELD BACK ${who(p)}. Why: ${p.held[0]}`)].join('\n'))}\nSay how many are ready and how many you're holding back and why, in two or three spoken sentences. Offer to write to one of them (follow_up); nothing goes without an approval card.`, false, true);
      }
      case 'ahead': {
        const v = auto.ahead.view();
        const jobs = v.jobs.filter((j) => j.on);
        const off = v.jobs.filter((j) => !j.on).map((j) => j.title);
        return reply(jobs.length ? `Jobs done at set times:\n${jobs.map((j) => `- ${j.title}, by the ${j.agent || 'removed'} agent, at ${j.time} on days ${j.days.join(', ')} (0 is Sunday)${j.problem ? `. Problem: ${j.problem}` : ''}`).join('\n')}\n${off.length ? `Stopped for now: ${off.join('; ')}\n` : ''}Answer briefly.` : `${off.length ? `Set up but stopped: ${off.join('; ')}. ` : ''}No jobs are set up to run ahead of time. Offer to set one up (add_job).`);
      }
      case 'decides': {
        const v = auto.decisions.view();
        const on = auto.limits.view().rules.filter((r) => r.on).map((r) => r.label);
        return reply(`${v.test ? `In the last test Jarvis predicted ${v.test.right} of ${v.test.total} past decisions; always guessing yes would have got ${v.test.alwaysYes}.` : `Not tested yet: ${v.have} past decisions so far, ${v.need} needed.`} Habits the owner agreed to: ${v.habits.length}. Allowed alone: ${on.join('; ') || 'nothing'}. Say this in two spoken sentences, honestly.`);
      }
      default: return reply('Unknown action.', true);
    }
  },
};
export const AUTOPILOT_TOOLS = [autopilotTool];
