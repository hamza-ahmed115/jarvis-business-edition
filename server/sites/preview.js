// Showing a website job's result: the built site served on 127.0.0.1 at a free port by a small file
// server that runs inside the macOS sandbox (static-server.mjs: reads only that folder, network only on
// 127.0.0.1), and before/after pictures taken by Chrome without a window (headless), in a throwaway
// profile in the job's folder, where the page's own code runs inside Chrome's own sandbox.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, createCdp } from '../screen/chrome-hands.js';
import { sandboxed, sandboxEnv, sandboxAvailable } from './sandbox.js';
import { isWindows, windowsJobEnv } from '../windows.js';

export { serveFolder } from './static-server.mjs';
const STATIC_SERVER = fileURLToPath(new URL('./static-server.mjs', import.meta.url));

/**
 * Windows: the file server is Jarvis's own small program and runs none of the site's code, and Windows' locked-down space can't
 * be relied on to let Chrome reach a server inside it. So it runs under Node's own permission system instead: it can read
 * that one folder and nothing else, write nothing and start nothing.
 */
export function windowsServer(folder) {
  const allowed = process.allowedNodeEnvironmentFlags;
  if (!allowed.has('--permission')) return null;
  return [process.execPath, ['--permission', ...(allowed.has('--allow-net') ? ['--allow-net'] : []), `--allow-fs-read=${folder}`, `--allow-fs-read=${STATIC_SERVER}`, STATIC_SERVER, folder]];
}

/**
 * Serve `dir` from the sandboxed file server. Resolves { url, port, close() }; rejects if the sandbox
 * or the server can't start (the job then shows no preview rather than serving outside the sandbox).
 */
export function startPreview(dir, { spawnImpl = spawn, available = sandboxAvailable, timeoutMs = 15_000, platform = process.platform } = {}) {
  if (!available()) return Promise.reject(Object.assign(new Error('no sandbox'), { code: 'SANDBOX' }));
  const folder = fs.realpathSync(dir);
  const own = isWindows(platform) ? windowsServer(folder) : sandboxed(process.execPath, [STATIC_SERVER, folder], { read: [folder, STATIC_SERVER], net: 'local' });
  if (!own) return Promise.reject(Object.assign(new Error('no permission system'), { code: 'SANDBOX' }));
  const [cmd, args] = own;
  const child = spawnImpl(cmd, args, { ...(isWindows(platform) ? { cwd: folder, env: windowsJobEnv(path.dirname(folder)), windowsHide: true } : { cwd: '/', env: sandboxEnv({}) }), stdio: ['pipe', 'pipe', 'ignore'] });
  return new Promise((resolve, reject) => {
    let out = '';
    const fail = (code) => { clearTimeout(timer); try { child.kill('SIGKILL'); } catch { /* gone */ } reject(Object.assign(new Error('preview failed'), { code })); };
    const timer = setTimeout(() => fail('PREVIEW_TIMEOUT'), timeoutMs);
    child.on('error', () => fail('PREVIEW_START'));
    child.on('exit', () => fail('PREVIEW_EXIT'));
    child.stdout.on('data', (c) => {
      out += c;
      const m = /\{"port":(\d+)\}/.exec(out);
      if (!m) return;
      clearTimeout(timer);
      child.removeAllListeners('exit');
      const port = Number(m[1]);
      resolve({
        url: `http://127.0.0.1:${port}/`, port,
        close: () => new Promise((r) => {
          if (child.exitCode !== null) { r(); return; }
          child.once('exit', () => r());
          try { child.stdin.end(); } catch { /* gone */ }
          setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 2000);
        }),
      });
    });
  });
}

/** The two picture sizes: a laptop screen and a phone. */
export const SHOT_SIZES = [{ size: 'desktop', width: 1440, height: 900 }, { size: 'phone', width: 390, height: 844 }];

/**
 * A picture of `url` at width × height, by Chrome without a window (headless, its own throwaway profile
 * in `workDir`, inside business-data/site-jobs), as a data: URL (JPEG), or null if it failed. Driven over the same
 * private DevTools pipe as Jarvis's browser, so it waits in real time for the page's entrance animations
 * (Chrome's own --screenshot option catches them half-way).
 */
export async function takeShot({ chromePath, url, width, height, workDir, logs = null, launch = launchChrome, waitMs = 2500 }) {
  const profileDir = path.join(workDir, `chrome-shot-${width}x${height}`);
  let cdp = null;
  try {
    cdp = createCdp(launch({ chromePath, profileDir, extraArgs: ['--headless=new', '--hide-scrollbars', '--disable-gpu', '--disable-extensions', '--disable-sync'] }));
    const page = await firstPage(cdp);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: page, flatten: true });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 }, sessionId);
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Page.navigate', { url }, sessionId, 20_000);
    await new Promise((r) => setTimeout(r, waitMs));
    const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }, sessionId, 20_000);
    if (!shot?.data || shot.data.length > 4 * 1024 * 1024) return null;   // too big to send to the window
    return `data:image/jpeg;base64,${shot.data}`;
  } catch (err) {
    logs?.error('sites', `a preview picture failed (${err?.code || 'error'})`);
    return null;
  } finally {
    await closeChrome(cdp);
    // Chrome may still be writing its profile as it quits; the job folder is removed at the end anyway.
    try { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* removed with the job folder */ }
  }
}

/** Ask Chrome to quit and wait (at most 5 s) until it has; then make sure. */
async function closeChrome(cdp) {
  if (!cdp || cdp.closed) return;
  const gone = new Promise((resolve) => { const off = cdp.on((m) => { if (m.method === '__closed') { off(); resolve(); } }); setTimeout(resolve, 5000); });
  cdp.send('Browser.close', {}, undefined, 5000).catch(() => {});
  await gone;
  try { cdp.kill(); } catch { /* gone already */ }
}

/** The page Chrome opens with (about:blank); it can take a moment to appear. */
async function firstPage(cdp) {
  for (let i = 0; i < 20; i += 1) {
    const { targetInfos = [] } = await cdp.send('Target.getTargets');
    const page = targetInfos.find((t) => t.type === 'page');
    if (page) return page.targetId;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw Object.assign(new Error('no page'), { code: 'NO_PAGE' });
}
