// A throwaway work copy of one of Jarvis's site copies, and its install and build: shared by website
// jobs (jobs.js) and "check my site" (check.js).
//
// Everything in a work copy is untrusted. Every program run on it (git, npm install and build) runs in
// the macOS sandbox (sandbox.js, through exec.js): writes only in the job's folder, no home folder, no
// .env, network only to npm's registry for the install. git is always told which repository to use
// (the site copy's own .git, which the team can't reach) and never finds one itself.

import fs from 'node:fs';
import path from 'node:path';
import { isWindows, removeOptions } from '../windows.js';

/** A step that couldn't be done; `reason` is a short code for the log and the Activity row. */
export class CopyFail extends Error { constructor(reason) { super(reason); this.reason = reason; } }

export const BUILD_DIRS = ['dist', 'build', 'out'];

/** Which kind of folder a path is in, for the log: never the path itself (it can hold personal names). */
function placeOf(p, job) {
  const s = String(p);
  if (job?.dir && (s === job.dir || s.startsWith(`${job.dir}/`) || s.startsWith(`${realOr(job.dir)}/`))) return s.includes('/node_modules/') ? 'the job\'s installed packages' : 'the job folder';
  if (s.startsWith(path.dirname(path.dirname(process.execPath)))) return 'Node\'s own folder';
  if (/\/package\.json$/.test(s)) return 'a package.json above the job folder';
  if (/^\/(private\/)?(tmp|var\/folders)\//.test(s)) return 'a temp folder';
  if (/^\/Users\//.test(s)) return 'the home folder';
  return 'a system folder';
}
const realOr = (p) => { try { return fs.realpathSync(p); } catch { return p; } };

/**
 * A short, safe reason a sandboxed install or build failed, from its output: the kind of error and the
 * kind of folder, e.g. "EPERM reading a package.json above the job folder" or "command not found: vite".
 * Never the site's code, the error text itself or full paths (the log must not hold personal data).
 */
export function failureHint(r, job, platform = process.platform) {
  let out = `${r?.stderr || ''}\n${r?.stdout || ''}`;
  // Windows paths are read as Mac ones (no drive letter, "/" for "\\"), so the same rules fit.
  if (isWindows(platform)) {
    const asMac = (s) => String(s).replace(/\b[A-Za-z]:(?=[\\/])/g, '').replace(/\\+/g, '/');
    out = asMac(out);
    if (job?.dir) job = { dir: asMac(job.dir) };
    const missing = /'?([\w.-]{1,40})'? is not recognized as an internal or external command/.exec(out);
    if (missing) return `command not found: ${missing[1]}`;
  }
  if (r?.killed) return 'it took too long';
  if (r?.error === 'SANDBOX') return 'the sandbox could not start';
  // Paths are usually quoted, and can hold spaces ("My Sites"); an unquoted one ends at a space.
  let m = /\b(EPERM|EACCES)\b[^\n]*?(?:'(\/[^'\n]+)'|"(\/[^"\n]+)"|(\/[^\s'":]+))/.exec(out)
    || /(?:Cannot read package config:?|operation not permitted)[^\n]*?(?:'(\/[^'\n]+)'|"(\/[^"\n]+)"|(\/[^:\n]+?)(?::|$))/m.exec(out);
  if (m) return `${/EACCES/.test(m[0]) ? 'EACCES' : 'EPERM'} reading ${placeOf(m.slice(1).filter((x) => x && x.startsWith('/'))[0] || '', job)}`;
  m = /(?:sh: |command not found: ?)([\w.@/-]{1,40})(?:: command not found)?/.exec(out);
  if (m && /not found/.test(m[0])) return `command not found: ${m[1].split('/').pop()}`;
  m = /Cannot find (?:module|package) '([@\w][\w.@/-]{0,60})'/.exec(out);
  if (m) return `missing package ${m[1].startsWith('/') ? `in ${placeOf(m[1], job)}` : m[1].split('/').slice(0, m[1].startsWith('@') ? 2 : 1).join('/')}`;
  m = /\b(ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ENOENT|E403|E404|ERR_[A-Z_]{3,40})\b/.exec(out);
  if (m) return `error ${m[1]}`;
  if (/SyntaxError|TypeError|ReferenceError|error TS\d+|\[vite\]|RollupError|Transform failed/.test(out)) return 'an error in the site\'s code';
  return 'no reason found in its output';
}

/**
 * @param run   the fenced command runner (exec.js)
 * A job here is { dir, work, index, abort } (plus what these steps fill in: base, root, node, hasBuild, made).
 */
export function createCopyTools({ run, logs = null }) {
  const gitDirOf = (site) => path.join(site.folder, '.git');
  // siteGit works on the site's folder; workGit on the job's work copy, with an index of the job's own
  // (so the site's folder and its index stay as they are).
  const siteGit = (site, args, job, timeoutMs = 120_000) => run('git', args, { cwd: site.folder, gitDir: gitDirOf(site), workTree: site.folder, timeoutMs, signal: job?.abort.signal });
  const workGit = (site, job, args, timeoutMs = 120_000) => run('git', args, {
    cwd: job.work, gitDir: gitDirOf(site), workTree: job.work, indexFile: job.index, write: [gitDirOf(site)], timeoutMs, signal: job.abort.signal,
  });

  /** True if the copy holds a .git file or folder of any letter case (outside installed packages): never trusted. */
  function plantedGit(dir) {
    const walk = (d, depth) => {
      let entries = [];
      try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return false; }
      for (const e of entries) {
        const low = e.name.normalize('NFC').toLowerCase();
        if (low === '.git') return true;
        if (low === 'node_modules' || depth > 30) continue;
        if (e.isDirectory() && walk(path.join(d, e.name), depth + 1)) return true;
      }
      return false;
    };
    return walk(dir, 0);
  }

  /**
   * The site's committed files, checked out into job.work. With `requireClean` (website jobs, whose
   * okay saves into the site) the site's folder must have no unsaved changes. Throws CopyFail.
   */
  async function makeWorkCopy(job, site, { requireClean = true } = {}) {
    let st = null;
    try { st = fs.lstatSync(gitDirOf(site)); } catch { /* none */ }
    if (!st?.isDirectory()) throw new CopyFail('site-git');
    if (requireClean) {
      const r = await siteGit(site, ['status', '--porcelain'], job);
      if (r.code !== 0) throw new CopyFail('git-status');
      if (r.stdout.trim()) throw new CopyFail('site-dirty');
    }
    let r = await siteGit(site, ['rev-parse', '--verify', 'HEAD'], job);
    if (r.code !== 0) throw new CopyFail('git-head');
    job.base = r.stdout.trim();
    for (const d of ['work', 'tmp', 'home', 'npm-cache']) fs.mkdirSync(path.join(job.dir, d), { recursive: true, mode: 0o700 });
    job.made = true;
    r = await workGit(site, job, ['read-tree', job.base]);
    if (r.code === 0) r = await workGit(site, job, ['checkout-index', '-a', '-f']);
    if (r.code !== 0) throw new CopyFail('work-copy');
    job.root = fs.realpathSync(job.work);
    const pkgFile = path.join(job.work, 'package.json');
    job.node = fs.existsSync(pkgFile);
    job.hasBuild = false;
    if (job.node) {
      try { job.hasBuild = !!JSON.parse(fs.readFileSync(pkgFile, 'utf8'))?.scripts?.build; } catch { job.hasBuild = false; }
    }
  }

  /** Install the site's own packages (their install scripts never run). False if it failed. */
  async function install(job) {
    if (!job.node) return true;
    const lock = fs.existsSync(path.join(job.work, 'package-lock.json'));
    const r = await run('npm', [lock ? 'ci' : 'install', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: job.work, net: 'npm', env: { npm_config_cache: path.join(job.dir, 'npm-cache') }, timeoutMs: 10 * 60_000, signal: job.abort.signal,
    });
    if (r.code !== 0) { logs?.error('sites', `installing packages failed (exit ${r.code}; ${failureHint(r, job)})`); return false; }
    return true;
  }

  /** Build. Returns the folder to serve (the copy itself for a plain HTML site), or null if the build failed. */
  async function build(job) {
    if (!job.node || !job.hasBuild) return job.work;
    for (const d of BUILD_DIRS) fs.rmSync(path.join(job.work, d), removeOptions());
    const r = await run('npm', ['run', 'build'], { cwd: job.work, timeoutMs: 5 * 60_000, signal: job.abort.signal });
    if (r.code !== 0) { logs?.error('sites', `the site build failed (exit ${r.code}; ${failureHint(r, job)})`); return null; }
    return BUILD_DIRS.map((d) => path.join(job.work, d)).find((d) => fs.existsSync(path.join(d, 'index.html'))) || null;
  }

  /** Remove a job's folder, only if it really is inside `jobsRoot`. */
  function removeJobDir(jobsRoot, job) {
    const rel = path.relative(jobsRoot, job.dir);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) fs.rmSync(job.dir, removeOptions());
  }

  return { gitDirOf, siteGit, workGit, plantedGit, makeWorkCopy, install, build, removeJobDir };
}
