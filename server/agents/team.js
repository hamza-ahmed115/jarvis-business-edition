// The owner's saved agents ("Your agents" on the Business page): each has a name, a job, standing instructions and
// the tools it may use, and stays until the owner removes it. Jobs still run in server/agents/jobs.js, with all its
// limits and guards; this file decides what a saved agent is given, and keeps its history.
//
// Who may change an agent:
//   - the owner, on the Agents page (every method marked OWNER below is only reached from server/app.js's
//     /api/business/team/... endpoints, which only Jarvis's own page can call);
//   - the owner, by asking Jarvis (decided 2026-12-26; before that Jarvis could only suggest). server/tools/agents.js
//     does exactly what was asked, never in a reply that has read other people's text (server/tools/own-word.js), and
//     asks once more before removing one. The Activity page says "as you asked".
//   - Jarvis's OWN ideas are still only suggestions: suggest(), review() and a bad fact check put one on the page, with
//     the exact change, and nothing happens until the owner says yes to it.
//
// An agent can belong to a team: just a name on the agent, so a team exists while somebody is in it. What an agent may
// do never depends on its team.
//
// Kept in <data folder>/team/agents.json, on this computer only. "Delete everything" removes it.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeJsonFile } from '../reminders.js';
import { cleanLine, cleanBlock } from '../business/store.js';
import { cleanRole } from './jobs.js';
import { TOOL_KINDS } from './policy.js';
import { ASKED } from '../tools/own-word.js';
import { listResults, RESULT_ID } from './results.js';
import { checkBrief, parseFactCheck, shouldPause, checkWords } from './factcheck.js';
import { REVIEW_SYSTEM, reviewContent, parseReview } from './review.js';

export const MAX_AGENTS = 12;
export const MAX_INSTRUCTIONS = 3000;
const MAX_RUNS = 100;
const MAX_CHECKS = 50;
const MAX_HISTORY = 10;
const MAX_SUGGESTIONS = 20;
export const CHECKER_ROLE = 'fact checker';

/** Three agents to start from (the owner adds them with one click and can change or remove each). */
export const STARTER_TEAM = [
  { name: 'researcher', job: 'Finds and compares things on the web', tools: ['web'],
    instructions: 'Search for the answer on more than one website. Prefer official pages over blogs. Give each fact with the page it came from and the date you saw it. If you can’t confirm something, say so plainly instead of guessing. Put the short answer first, then a table when you compare options.' },
  { name: 'writer', job: 'Drafts posts, emails and documents in your tone', tools: ['files', 'write'],
    instructions: 'Write in the owner’s tone of voice from their business notes. Use only prices, services and facts that are in the brief, the notes or the files you were given. Never invent an offer, a price or a customer quote. Keep sentences short and plain. If something you need is missing, name it.' },
  { name: 'analyst', job: 'Works through spreadsheets and spots patterns', tools: ['files', 'write', 'commands'],
    instructions: 'Work out totals with a small script, never in your head. Say which file and columns each number came from. Point out missing or odd-looking rows. Give the three findings that matter most first, then the table.' },
];

/** "the marketing team" -> "Marketing". '' for no team. */
export function cleanTeam(v) {
  const t = cleanLine(v, 60).replace(/[^\p{L}\p{N} &'’/-]/gu, '').replace(/^(the|my|our)\s+/i, '').replace(/\s+team$/i, '').trim().slice(0, 30);
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
}
const cleanTools = (list) => Object.keys(TOOL_KINDS).filter((k) => Array.isArray(list) && list.includes(k));
const sameTools = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

/** An agent as typed or suggested -> { agent } or { problem }. Pure. The name becomes part of a folder name, so letters only. */
export function cleanAgent(input = {}) {
  const raw = String(input.name ?? '').trim();
  const name = /[a-z]/i.test(raw) ? cleanRole(raw) : '';
  const job = cleanLine(input.job, 140);
  const instructions = cleanBlock(input.instructions, MAX_INSTRUCTIONS);
  if (!name) return { problem: 'name' };
  if (name === CHECKER_ROLE) return { problem: 'taken' };     // Jarvis's own checker keeps its name
  if (!job) return { problem: 'job' };
  if (!instructions) return { problem: 'instructions' };
  // Left out means "not said": saving an agent without a team never takes it out of the one it is in.
  return { agent: { name, job, instructions, tools: cleanTools(input.tools), ...(input.team === undefined ? {} : { team: cleanTeam(input.team) }) } };
}

/**
 * @param root     the data folder; null keeps everything in working memory (tests)
 * @param jobs     the agent job runner (server/agents/jobs.js), or null
 * @param brain    () => the metered brain ({ ready, complete })
 * @param business the business store (the About notes go into a review)
 * @param hooks    { onRun, onSuggestions }: the limits the owner set (server/autopilot/limits.js) listen here
 */
export function createTeam({ root = null, workRoot = null, jobs = null, brain = () => null, business = null, activity = null, logs = null, now = Date.now, hooks = {} } = {}) {
  const file = root ? path.join(root, 'team', 'agents.json') : null;
  const empty = () => ({ agents: [], runs: [], checks: [], suggestions: [], reviewedAt: null, reviewSummary: '' });
  let data = empty();
  try { if (file) data = { ...empty(), ...JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch (err) {
    if (err.code !== 'ENOENT') logs?.error('team', `could not read the saved agents (${err.code || 'unreadable'})`);
  }
  let epoch = 0;             // goes up on "Delete everything", so a job ending afterwards writes nothing back
  let reviewing = null;
  const announce = [];

  /** Apply a change to a copy and keep it only if it was saved. */
  function commit(change) {
    const next = structuredClone(data);
    const out = change(next);
    if (out?.ok === false) return out;
    if (!writeJsonFile(root, file, next, logs, 'team')) return { ok: false, kind: 'save' };
    data = next;
    return { ok: true, ...(out || {}) };
  }
  const newId = (p) => `${p}${crypto.randomBytes(5).toString('hex')}`;
  const byId = (d, id) => d.agents.find((a) => a.id === String(id));
  /** A saved agent by its id or name, as Jarvis's brain or a job writes it. */
  function find(ref) {
    const t = String(ref ?? '').trim();
    if (!t) return null;
    return byId(data, t) || data.agents.find((a) => a.name === cleanRole(t)) || null;
  }
  /** An existing team's own spelling, so "marketing" and "Marketing" are one team. */
  const sameTeam = (d, team) => d.agents.find((a) => (a.team || '').toLowerCase() === team.toLowerCase())?.team || team;
  const label = (name) => name.charAt(0).toUpperCase() + name.slice(1);

  /** The Activity record: which agent and what kind of change, never the instructions. */
  function note(name, line, state = 'done') {
    const t = now();
    activity?.record?.({ id: newId('t'), kind: 'team', proposedAt: t, endedAt: t, state, facts: { agent: name }, line });
  }

  /** Change an agent, keeping how it was (for Undo). */
  function change(a, patch, why) {
    a.history = [{ at: now(), why, before: { name: a.name, job: a.job, instructions: a.instructions, tools: a.tools } }, ...(a.history || [])].slice(0, MAX_HISTORY);
    Object.assign(a, patch, { updatedAt: now(), version: a.version + 1 });
  }
  function add(d, agent, by) {
    if (d.agents.length >= MAX_AGENTS) return { ok: false, kind: 'full' };
    if (d.agents.some((x) => x.name === agent.name)) return { ok: false, kind: 'taken' };
    const a = { id: newId('g'), team: '', ...agent, ...(agent.team ? { team: sameTeam(d, agent.team) } : {}), paused: false, pausedWhy: '', by, createdAt: now(), updatedAt: now(), version: 1, history: [] };
    d.agents.push(a);
    return { ok: true, id: a.id };
  }

  /** A suggestion for the page. `after` holds only what would change. One waiting suggestion of a kind per agent. */
  function addSuggestion(d, s) {
    d.suggestions = d.suggestions.filter((x) => !(x.kind === s.kind && (s.agentId ? x.agentId === s.agentId : x.after?.name === s.after?.name)));
    d.suggestions.unshift({ id: newId('s'), at: now(), ...s });
    d.suggestions = d.suggestions.slice(0, MAX_SUGGESTIONS);
  }
  /** A suggested change to an agent, cleaned; null when it changes nothing. */
  function changeFor(a, raw) {
    const after = {};
    const text = typeof raw.instructions === 'string' ? cleanBlock(raw.instructions, MAX_INSTRUCTIONS) : '';
    if (text && text !== a.instructions) after.instructions = text;
    // One word that isn't a tool means the answer can't be trusted: dropping it would read as "take that tool away".
    if (Array.isArray(raw.tools) && raw.tools.every((k) => typeof k === 'string' && Object.hasOwn(TOOL_KINDS, k))) { const t = cleanTools(raw.tools); if (!sameTools(t, a.tools)) after.tools = t; }
    return Object.keys(after).length ? after : null;
  }

  const checksFor = (id) => data.checks.filter((c) => c.agentId === id);
  const resultsById = () => new Map((workRoot ? listResults(workRoot, { max: 200 }) : []).map((r) => [r.id, r]));
  function readResult(r) { try { return fs.readFileSync(r.file, 'utf8').slice(0, 60_000); } catch { return ''; } }

  /** A finished job (called by jobs.js): remember it under its agent, or read a fact check's answer. */
  function finished(job, { epoch: started, check = null }) {
    if (started !== epoch) return;
    if (!check) {
      commit((d) => {
        if (!byId(d, job.agentId)) return;
        d.runs.unshift({ id: job.id, agentId: job.agentId, title: job.title, at: job.endedAt, state: job.state, gap: job.gap || '', dollars: job.dollars, resultId: job.resultId, private: job.private });
        d.runs = d.runs.slice(0, MAX_RUNS);
      });
      const agent = byId(data, job.agentId);
      if (agent) hooks.onRun?.({ agent: { id: agent.id, name: agent.name, tools: [...agent.tools] }, run: { state: job.state, resultId: job.resultId } });
      return;
    }
    if (job.state !== 'done') return;          // stopped or failed: its own card says so
    const found = parseFactCheck(job.body);
    if (!found) { announce.push({ key: `check|${job.id}`, say: 'I couldn’t read the fact check’s answer, so I haven’t counted it.' }); return; }
    let paused = '';
    commit((d) => {
      d.checks.unshift({ id: newId('c'), agentId: check.agentId, resultId: check.resultId, title: check.title, at: job.endedAt, checkResultId: job.resultId, words: checkWords(found), ...found });
      d.checks = d.checks.slice(0, MAX_CHECKS);
      const a = byId(d, check.agentId);
      if (!a || a.paused || !shouldPause(found)) return;
      paused = a.name;
      addSuggestion(d, { kind: 'pause', from: 'check', agentId: a.id, base: a.version, problem: `Its facts didn’t hold up in “${check.title}”.`, evidence: `${checkWords(found)}${found.wrong[0] ? ` For example: ${found.wrong[0]}` : ''}`, after: {} });
    });
    if (paused) announce.push({ key: `check|${job.id}`, say: `I suggest pausing the ${paused} agent until its instructions are fixed. It’s waiting for your okay on the Agents page.` });
    hooks.onSuggestions?.();
  }

  /** What a suggestion looks like on the page (with how the agent is now, for a before and after). */
  function suggestionView(s) {
    const a = s.agentId ? byId(data, s.agentId) : null;
    const added = s.after?.tools ? s.after.tools.filter((t) => !(a?.tools || []).includes(t)) : [];
    return {
      id: s.id, kind: s.kind, from: s.from, at: s.at, agentId: s.agentId || null, name: a?.name || s.after?.name || '', problem: s.problem || '', evidence: s.evidence || '',
      before: a ? { instructions: a.instructions, tools: a.tools } : null, after: s.after || {}, moreAccess: s.kind === 'change' ? added : [],
      stale: !!a && a.version !== s.base,
    };
  }

  async function doReview() {
    const started = epoch;
    const b = brain();
    if (!b?.ready) return { ok: false, kind: 'key' };
    const results = resultsById();
    const agents = data.agents.map((agent) => {
      const runs = data.runs.filter((r) => r.agentId === agent.id).slice(0, 6);
      return {
        agent, runs, checks: checksFor(agent.id).slice(0, 3),
        results: runs.map((r) => results.get(r.resultId)).filter(Boolean).slice(0, 3).map((r) => ({ title: r.title, text: readResult(r) })),
      };
    });
    const versions = new Map(data.agents.map((a) => [a.id, a.version]));
    const answer = await b.complete({ system: REVIEW_SYSTEM, content: reviewContent({ about: business?.contextForPrompt?.() || '', agents }), maxTokens: 8000, task: 'agent-review' });
    if (started !== epoch) return { ok: false, kind: 'gone' };
    const v = parseReview(answer.text);
    if (!v) return { ok: false, kind: 'unreadable' };
    let made = 0;
    const out = commit((d) => {
      // A new review replaces what the last one suggested; suggestions from chat and fact checks stay.
      d.suggestions = d.suggestions.filter((s) => s.from !== 'review');
      const seen = new Set();
      for (const c of v.changes) {
        const a = byId(d, c.agent);
        if (!a || seen.has(a.id) || versions.get(a.id) !== a.version) continue;     // unknown, or changed while Claude was reading
        seen.add(a.id);
        const words = { from: 'review', agentId: a.id, base: a.version, problem: cleanLine(c.problem, 300), evidence: cleanLine(c.evidence, 400) };
        const after = changeFor(a, c);
        if (after) { addSuggestion(d, { kind: 'change', ...words, after }); made += 1; }
        if (c.pause === true && !a.paused) { addSuggestion(d, { kind: 'pause', ...words, after: {} }); made += 1; }
      }
      for (const n of v.newAgents) {
        const { agent } = cleanAgent(n);
        if (!agent || d.agents.some((x) => x.name === agent.name)) continue;
        addSuggestion(d, { kind: 'new', from: 'review', problem: cleanLine(n.why, 300), evidence: '', after: agent });
        made += 1;
      }
      d.reviewedAt = now();
      d.reviewSummary = cleanLine(v.summary, 400);
    });
    if (!out.ok) return out;
    logs?.event?.({ type: 'agent-review', agents: agents.length, suggestions: made });
    hooks.onSuggestions?.();
    return { ok: true, suggestions: made, summary: data.reviewSummary };
  }

  const api = {
    find,
    get reviewing() { return !!reviewing; },

    /** Everything the Agents page shows. */
    view() {
      const results = resultsById();
      return {
        agents: data.agents.map((a) => ({
          id: a.id, name: a.name, team: a.team || '', job: a.job, instructions: a.instructions, tools: a.tools, paused: a.paused, pausedWhy: a.pausedWhy, by: a.by, updatedAt: a.updatedAt,
          canUndo: !!a.history?.length, undoWhat: a.history?.[0]?.why || '',
          runs: data.runs.filter((r) => r.agentId === a.id).slice(0, 5).map((r) => {
            const c = data.checks.find((x) => x.resultId === r.resultId);
            return {
              title: r.title, at: r.at, state: r.state, gap: r.gap, dollars: r.dollars, resultId: results.has(r.resultId) ? r.resultId : null,
              check: c ? { words: c.words, wrong: c.wrong, notFound: c.notFound, resultId: results.has(c.checkResultId) ? c.checkResultId : null } : null,
            };
          }),
        })),
        suggestions: data.suggestions.map(suggestionView),
        reviewedAt: data.reviewedAt, reviewSummary: data.reviewSummary, reviewing: !!reviewing, busy: !!jobs?.running, max: MAX_AGENTS,
      };
    },

    /** The saved agents, for Jarvis's brain (names and what they are for; their instructions stay out). '' when there are none. */
    forPrompt() {
      if (!data.agents.length) return '';
      return `Saved agents (use send_agent with "agent" set to the name when one fits the job):\n${data.agents.map((a) => `- ${a.name}${a.team ? ` [${a.team} team]` : ''}: ${a.job}${a.paused ? ' (PAUSED: it can\'t be sent until the owner asks to start it again)' : ''}`).join('\n')}`;
    },

    /**
     * What send_agent may start for this input: { input, saved? } or { error }. A saved agent keeps to its own tools, whatever
     * was asked for; a job for a saved agent's name counts as that agent, so a paused one can't be sent under its own name.
     */
    prepare(input = {}) {
      const asked = String(input.agent ?? '').trim();
      const a = find(asked) || (!asked ? data.agents.find((x) => x.name === cleanRole(input.role)) : null);
      if (asked && !a) return { error: `There is no saved agent called "${cleanLine(asked, 40)}". Saved agents: ${data.agents.map((x) => x.name).join(', ') || 'none'}.` };
      if (!a) return { input };
      if (a.paused) return { error: `The ${a.name} agent is paused${a.pausedWhy ? ` (${a.pausedWhy})` : ''}, so it can't be sent. Tell the owner in one sentence; they can ask you to start it again. Don't send another agent in its place unless they ask.` };
      // Prices, services and tone from the About page, only for an agent with no web access: a bad web page could otherwise
      // make it put the owner's notes in an address or a search.
      const notes = a.tools.includes('web') ? '' : business?.contextForPrompt?.() || '';
      const wanted = cleanTools(input.tools);
      const tools = wanted.length ? wanted.filter((t) => a.tools.includes(t)) : a.tools;
      return { input: { ...input, role: a.name, tools }, saved: { id: a.id, name: a.name, instructions: a.instructions, tools: [...a.tools], notes } };
    },
    /** For jobs.start: called when the saved agent's job ends. */
    onDone() { const started = epoch; return (job) => finished(job, { epoch: started }); },

    /** Give a saved agent a job. */
    run(id, brief, { onNote = null, title = '' } = {}) {
      const a = byId(data, id);
      if (!a || !jobs) return { ok: false, kind: 'gone' };
      if (a.paused) return { ok: false, kind: 'paused-agent' };
      const text = cleanBlock(brief, 4000);
      if (!text) return { ok: false, kind: 'empty' };
      const p = api.prepare({ agent: a.id, job: cleanLine(title || text, 100), brief: text, tools: [] });
      const out = jobs.start(p.input, { onNote, saved: p.saved, onDone: api.onDone() });
      return out.ok ? { ok: true, line: out.line } : { ok: false, kind: 'start', line: out.line || out.error };
    },

    /**
     * Check one result's facts: a result id, or a saved agent's latest finished result. Starts the checking agent.
     * The checker is always Jarvis's own, never one of the saved agents.
     */
    checkFacts({ agent = null, result = null } = {}, { onNote = null } = {}) {
      if (!jobs) return { ok: false, kind: 'gone' };
      const results = resultsById();
      const a = agent ? find(agent) : null;
      if (agent && !a) return { ok: false, kind: 'gone' };
      let id = result ? String(result).toLowerCase() : null;
      if (!id && a) id = data.runs.find((r) => r.agentId === a.id && r.state === 'done' && results.has(r.resultId))?.resultId || null;
      if (!id || !RESULT_ID.test(id) || !results.has(id)) return { ok: false, kind: 'no-result' };
      const r = results.get(id);
      const run = data.runs.find((x) => x.resultId === id);
      const started = epoch;
      const out = jobs.start({
        role: CHECKER_ROLE, job: `Checking the facts in “${cleanLine(r.title || 'a result', 90)}”`, tools: ['web'], use: [id],
        brief: checkBrief({ title: cleanLine(r.title || 'a result', 120), resultText: readResult(r), shareLinks: run?.private === false }),
      }, { onNote, onDone: (job) => finished(job, { epoch: started, check: { agentId: run?.agentId || null, resultId: id, title: cleanLine(r.title || 'a result', 120) } }) });
      return out.ok ? { ok: true, line: out.line } : { ok: false, kind: 'start', line: out.line || out.error };
    },

    /** Review every agent and put suggestions on the page. One at a time; asking again joins the one running. */
    async review() {
      reviewing ||= doReview().catch((err) => {
        logs?.error('team', `the review failed (${err.kind || err.status || 'error'})`);
        return { ok: false, kind: ['key', 'paused'].includes(err.kind) ? err.kind : 'claude' };
      }).finally(() => { reviewing = null; });
      return reviewing;
    },
    /** The same, asked for in conversation: Jarvis says the outcome when it is done. */
    reviewLater() {
      const key = `review|${now()}`;
      void api.review().then((out) => {
        if (out.kind === 'gone') return;
        const n = out.suggestions;
        announce.push({
          key,
          say: !out.ok ? (out.kind === 'paused' ? 'I couldn’t review your agents: this month’s spending limit is reached.' : 'I couldn’t finish reviewing your agents. Try again in a minute.')
            : n ? `I’ve reviewed your agents. ${n === 1 ? 'One suggestion is' : `${n} suggestions are`} waiting for your okay on the Agents page.` : 'I’ve reviewed your agents and have nothing to change.',
        });
      });
    },

    /** Jarvis's own idea from a conversation: a change to a saved agent, or a new one. Only a suggestion. */
    suggest(raw = {}) {
      const why = cleanLine(raw.why, 300);
      if (raw.agent) {
        const a = find(raw.agent);
        if (!a) return { ok: false, kind: 'gone' };
        const after = changeFor(a, raw);
        if (!after) return { ok: false, kind: 'same' };
        return commit((d) => { addSuggestion(d, { kind: 'change', from: 'chat', agentId: a.id, base: a.version, problem: why, evidence: '', after }); return { name: a.name }; });
      }
      const { agent, problem } = cleanAgent(raw);
      if (!agent) return { ok: false, kind: 'missing', problem };
      if (data.agents.some((x) => x.name === agent.name)) return { ok: false, kind: 'taken' };
      return commit((d) => { addSuggestion(d, { kind: 'new', from: 'chat', problem: why, evidence: '', after: agent }); return { name: agent.name }; });
    },

    /** Pause: the owner on the page, or Jarvis when the owner asks for it. */
    pause(ref, why = 'paused by you') {
      const a = find(ref);
      if (!a) return { ok: false, kind: 'gone' };
      const out = commit((d) => { const x = byId(d, a.id); x.paused = true; x.pausedWhy = cleanLine(why, 200); d.suggestions = d.suggestions.filter((s) => !(s.kind === 'pause' && s.agentId === a.id)); return { name: x.name }; });
      if (out.ok) note(a.name, 'Paused');
      return out;
    },

    // ---------------------------------------------------------------- OWNER only: the page's endpoints, and Jarvis when
    // the owner asked for exactly this (by = ASKED, server/tools/agents.js)

    /** Add several agents at once, all or none. Each is { name, job, instructions, tools, team }. */
    create(list, { by = ASKED } = {}) {
      const ready = [];
      for (const raw of Array.isArray(list) ? list : []) {
        const { agent, problem } = cleanAgent(raw || {});
        if (!agent) return { ok: false, kind: problem === 'taken' ? 'taken' : 'missing', problem, name: cleanLine(raw?.name, 40) };
        ready.push(agent);
      }
      if (!ready.length) return { ok: false, kind: 'missing', problem: 'agent' };
      const out = commit((d) => {
        for (const agent of ready) { const one = add(d, agent, 'jarvis'); if (!one.ok) return { ...one, name: agent.name }; }
        return { ok: true, names: ready.map((a) => a.name) };
      });
      if (out.ok) for (const a of ready) note(a.name, `Added ${by}`);
      return out;
    },
    /** Change parts of one agent; what isn't given stays as it is. */
    update(ref, patch = {}, { by = ASKED } = {}) {
      const a = find(ref);
      if (!a) return { ok: false, kind: 'gone' };
      const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
      const { agent, problem } = cleanAgent({ name: a.name, job: a.job, instructions: a.instructions, tools: a.tools, ...given });
      if (!agent) return { ok: false, kind: problem === 'taken' ? 'taken' : 'missing', problem };
      if (agent.name === a.name && agent.job === a.job && agent.instructions === a.instructions && sameTools(agent.tools, a.tools)) return { ok: false, kind: 'same' };
      const out = commit((d) => {
        if (d.agents.some((x) => x.id !== a.id && x.name === agent.name)) return { ok: false, kind: 'taken' };
        change(byId(d, a.id), agent, by === ASKED ? 'the change you asked for' : 'your edit');
        return { ok: true, name: agent.name, moreAccess: agent.tools.filter((t) => !a.tools.includes(t)) };
      });
      if (out.ok) note(out.name, `Changed ${by}`);
      return out;
    },
    /** Put agents in a team ('' takes them out). All or none. */
    move(refs, team, { by = ASKED } = {}) {
      const who = (Array.isArray(refs) ? refs : [refs]).map((ref) => ({ ref, a: find(ref) }));
      const lost = who.find((w) => !w.a);
      if (!who.length || lost) return { ok: false, kind: 'gone', name: cleanLine(lost?.ref, 40) };
      const to = cleanTeam(team);
      const out = commit((d) => {
        const name = to && sameTeam(d, to);
        for (const { a } of who) byId(d, a.id).team = name;
        return { ok: true, team: name, names: who.map(({ a }) => a.name) };
      });
      if (out.ok) for (const { a } of who) note(a.name, `${to ? `Put in the ${out.team} team` : 'Taken out of its team'} ${by}`);
      return out;
    },

    resume(id, { by = 'by you' } = {}) {
      const a = byId(data, id);
      if (!a) return { ok: false, kind: 'gone' };
      const out = commit((d) => { const x = byId(d, id); x.paused = false; x.pausedWhy = ''; });
      if (out.ok) note(a.name, `Started again ${by}`);
      return out;
    },
    /** Add an agent (no id) or change one. */
    save(raw = {}) {
      const { agent, problem } = cleanAgent(raw);
      if (!agent) return { ok: false, kind: problem === 'taken' ? 'taken' : 'missing', problem };
      const out = commit((d) => {
        if (!raw.id) return add(d, agent, 'you');
        const a = byId(d, raw.id);
        if (!a) return { ok: false, kind: 'gone' };
        if (d.agents.some((x) => x.id !== a.id && x.name === agent.name)) return { ok: false, kind: 'taken' };
        if (agent.team) agent.team = sameTeam(d, agent.team);
        change(a, agent, 'your edit');
        return { ok: true, id: a.id };
      });
      if (out.ok) note(agent.name, raw.id ? 'Changed by you' : 'Added by you');
      return out;
    },
    addStarters({ by = 'by you' } = {}) {
      const out = commit((d) => { let added = 0; for (const s of STARTER_TEAM) if (add(d, structuredClone(s), 'starter').ok) added += 1; return { ok: true, added }; });
      if (out.ok && out.added) note('starter team', `${out.added} agents added ${by}`);
      return out;
    },
    remove(id, { by = 'by you' } = {}) {
      const a = byId(data, id);
      if (!a) return { ok: false, kind: 'gone' };
      const out = commit((d) => {
        d.agents = d.agents.filter((x) => x.id !== a.id);
        for (const k of ['runs', 'checks', 'suggestions']) d[k] = d[k].filter((x) => x.agentId !== a.id);
      });
      if (out.ok) note(a.name, `Removed ${by}`);
      return out;
    },
    /** Put an agent back to how it was before its last change. */
    undo(id, { by = 'by you' } = {}) {
      const a = byId(data, id);
      if (!a?.history?.length) return { ok: false, kind: 'gone' };
      const out = commit((d) => {
        const x = byId(d, id);
        const [last, ...rest] = x.history;
        if (d.agents.some((y) => y.id !== x.id && y.name === last.before.name)) return { ok: false, kind: 'taken' };
        Object.assign(x, last.before, { history: rest, updatedAt: now(), version: x.version + 1 });
      });
      if (out.ok) note(a.name, `Last change undone ${by}`);
      return out;
    },
    /** The owner's yes to one suggestion: exactly what the page showed, and only if the agent hasn't changed since. */
    approve(id, { by = 'you' } = {}) {
      const limits = by === 'limits';
      const s = data.suggestions.find((x) => x.id === String(id));
      if (!s) return { ok: false, kind: 'gone' };
      const what = { new: 'New agent, suggested by Jarvis and approved by you', change: `Change suggested by Jarvis and ${limits ? 'made within your limits' : 'approved by you'}`, pause: `Paused: suggested by Jarvis and ${limits ? 'done within your limits' : 'approved by you'}` }[s.kind];
      let name = '';
      const out = commit((d) => {
        if (s.kind === 'new') {
          name = s.after.name;
          const r = add(d, structuredClone(s.after), 'jarvis');
          if (!r.ok) return r;
        } else {
          const a = byId(d, s.agentId);
          if (!a) return { ok: false, kind: 'gone' };
          if (a.version !== s.base) return { ok: false, kind: 'changed' };
          name = a.name;
          if (s.kind === 'pause') { a.paused = true; a.pausedWhy = s.problem; } else {
            change(a, structuredClone(s.after), limits ? 'a tool taken away within your limits' : 'a suggestion you approved');
            // Another suggestion for the same agent (a pause next to new instructions) was shown with it: still valid.
            for (const o of d.suggestions) if (o.agentId === a.id && o.base === s.base && o.kind === 'pause') o.base = a.version;
          }
        }
        d.suggestions = d.suggestions.filter((x) => x.id !== s.id);
        return { ok: true };
      });
      if (out.ok) note(name, what);
      return out;
    },
    /**
     * Suggestions that only take something away: a pause, or fewer tools and nothing else. The only ones the owner's
     * limits may apply without a click. From a review or a fact check, never from a conversation.
     */
    tightening() {
      return data.suggestions.filter((s) => {
        const a = byId(data, s.agentId);
        if (!a || a.version !== s.base || !['review', 'check'].includes(s.from)) return false;
        if (s.kind === 'pause') return true;
        return s.kind === 'change' && Object.keys(s.after).join() === 'tools' && s.after.tools.every((t) => a.tools.includes(t));
      }).map((s) => s.id);
    },
    decline(id) {
      const s = data.suggestions.find((x) => x.id === String(id));
      if (!s) return { ok: false, kind: 'gone' };
      const name = s.after?.name || byId(data, s.agentId)?.name || '';
      const out = commit((d) => { d.suggestions = d.suggestions.filter((x) => x.id !== s.id); });
      if (out.ok) note(name, 'You said no to a suggestion', 'cancelled');
      return out;
    },
    /** A result's file, to open it. Only results Jarvis's agents made. */
    resultFile(id) { return resultsById().get(String(id))?.file || null; },

    takeAnnouncements() { return announce.splice(0); },
    /** What the security report needs: each agent's name, tools and whether it is paused. */
    access: () => data.agents.map((a) => ({ id: a.id, name: a.name, tools: [...a.tools], paused: a.paused })),
    label,
    /** Delete everything (Privacy). */
    reset() { epoch += 1; data = empty(); announce.length = 0; },
  };
  return api;
}
