// Ending everything a sandboxed command started (tester round 26, BUG-89). Killing the command's process
// group isn't enough: site code can start a program in a new group or session (detached, setsid), which
// would outlive Stop, the job and Jarvis. Three ways to find those programs, each only ever matching
// processes that came from this command:
//   1. its process group, killed first (exec.js);
//   2. family records: while it runs, the process table is read every 250 ms and every descendant is
//      noted with its start time; at the end those still running are killed, but only if the pid AND its
//      start time still match (so a reused pid is never hit);
//   3. the folder: once no other command is running in the same folder, every process of this user whose
//      current folder is inside it, that started after the first of those commands began, and that does
//      NOT descend from Jarvis (the Agent SDK and its shell work there too) is killed. A program that left
//      the family before a reading (a quick double fork) still starts where the command ran, and is
//      adopted by launchd. Nothing else of the owner's runs inside a job's work copy.
// (An environment marker was tried first: macOS doesn't show a sandboxed process's environment to ps.)
// Limits: a program that double-forks between two readings AND changes its folder (it can only go where
// the sandbox lets it read) would be missed; it stays inside the sandbox (no network, no home folder,
// writes only in the job's folders). Start times are to the second.

import { execFile, execFileSync } from 'node:child_process';
import path from 'node:path';

const POLL_MS = 250;
const units = new Map();   // folder -> { live: commands running there, since: start of the first of them }

const inside = (root, p) => { const r = path.relative(root, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
const tool = (file, args) => new Promise((resolve) => {
  execFile(file, args, { encoding: 'utf8', timeout: 5000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => resolve(String(stdout || '')));
});

/** ps's start time ("Sun Dec 20 13:32:51 2026") as milliseconds. */
const startMs = (s) => { const t = Date.parse(s); return Number.isFinite(t) ? t : NaN; };

/** The process table: pid -> { ppid, start } (start as ps prints it). */
function parseTable(text) {
  const table = new Map();
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (m) table.set(Number(m[1]), { ppid: Number(m[2]), start: m[3] });
  }
  return table;
}
export const processTable = async () => parseTable(await tool('/bin/ps', ['-A', '-o', 'pid=,ppid=,lstart=']));

/** pid -> current folder, for this user's processes. */
export async function processFolders() {
  const out = new Map();
  let pid = null;
  for (const line of (await tool('/usr/sbin/lsof', ['-a', '-d', 'cwd', '-u', String(process.getuid()), '-Fpn'])).split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid) out.set(pid, line.slice(1));
  }
  return out;
}

/** Is `pid` (or any of its parents) the process `ancestor`? */
function descendsFrom(table, pid, ancestor) {
  for (let p = pid, hops = 0; p > 1 && hops < 200; p = table.get(p)?.ppid ?? 0, hops++) if (p === ancestor) return true;
  return false;
}

const kill = (pid) => { try { process.kill(pid, 'SIGKILL'); return true; } catch { return false; } };

/**
 * Watches one command: its first process `pid`, run in the folder `unit` (a real path). watch() starts the
 * readings; finish() stops them and kills every remaining process from the command. `sweepFolder: false`
 * leaves out the folder check (for git, which runs no site code and also works in the site's own folder).
 */
export function createReaper(pid, unit, { pollMs = POLL_MS, now = Date.now, sweepFolder: mayUseFolder = true } = {}) {
  const family = new Map();       // pid -> start time, every descendant seen
  let timer = null;
  let busy = null;
  const u = units.get(unit) || { live: 0, since: now() };
  if (mayUseFolder) {
    if (!u.live) u.since = now();
    u.live += 1;
    units.set(unit, u);
  }

  function record() {
    busy ||= (async () => {
      try {
        const table = await processTable();
        const root = table.get(pid);
        if (root && !family.has(pid)) family.set(pid, root.start);
        // Children of anything already in the family join it (until nothing new: grandchildren too).
        for (let grew = true; grew;) {
          grew = false;
          for (const [p, info] of table) {
            if (!family.has(p) && family.has(info.ppid) && table.get(info.ppid)?.start === family.get(info.ppid)) { family.set(p, info.start); grew = true; }
          }
        }
      } finally { busy = null; }
    })();
    return busy;
  }

  return {
    family,
    watch() {
      void record();
      timer = setInterval(() => void record(), pollMs);
      timer.unref?.();
    },
    /** Kills what is left; resolves how many processes were killed. */
    async finish() {
      clearInterval(timer);
      await record().catch(() => {});
      if (mayUseFolder) u.live -= 1;
      const sweepFolder = mayUseFolder && u.live === 0;
      const since = Math.floor(u.since / 1000) * 1000;
      if (sweepFolder) units.delete(unit);
      let killed = 0;
      for (let round = 0; round < 3; round++) {
        const table = await processTable();
        const targets = new Set();
        for (const [p, start] of family) if (table.get(p)?.start === start) targets.add(p);
        if (sweepFolder) {
          for (const [p, cwd] of await processFolders()) {
            const started = startMs(table.get(p)?.start);
            // Jarvis's own programs (the Agent SDK and its shell also work in the work copy) are never
            // swept: only processes that no longer descend from Jarvis, as an escaped program doesn't.
            if (inside(unit, cwd) && started >= since && !descendsFrom(table, p, process.pid)) targets.add(p);
          }
        }
        targets.delete(process.pid);
        if (!targets.size) break;
        for (const p of targets) if (kill(p)) killed += 1;
        await new Promise((r) => setTimeout(r, 100));
      }
      return killed;
    },
  };
}

/** For Jarvis's own exit (no time to wait): kills the recorded family members that are still the same processes. */
export function killFamiliesSync(families) {
  if (!families.some((f) => f.size)) return;
  let table;
  try { table = parseTable(execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,lstart='], { encoding: 'utf8', timeout: 5000, maxBuffer: 32 * 1024 * 1024 })); } catch { return; }
  for (const f of families) for (const [p, start] of f) if (p !== process.pid && table.get(p)?.start === start) kill(p);
}
