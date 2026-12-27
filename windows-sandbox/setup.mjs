// Windows only, started by "Turn on website jobs.bat": switches the locked-down space for website jobs and agents' scripts on
// (`on`) or takes it off this PC again (`off`). server/sites/win-sandbox.js says what the space is. Nothing here reads .env.

import path from 'node:path';
import { DATA_DIR } from '../server/config.js';
import { isWindows } from '../server/windows.js';
import { checkWindowsSandbox, installWindowsSandbox, removeWindowsSandbox, windowsSpaceLine } from '../server/sites/win-sandbox.js';

const say = (...lines) => { for (const l of lines) console.log(l); };
// The words Windows' own helper uses for what went wrong are kept short, for a photo of this window to be useful.
const logs = { error: (_part, text) => say(`(Details: ${text})`) };
const folders = ['sites', 'site-jobs', 'agent-work'].map((d) => path.join(DATA_DIR, d));

async function on() {
  let state = await checkWindowsSandbox({ dataRoot: DATA_DIR, folders, logs });
  if (state.why === 'folder') { say('', windowsSpaceLine()); return false; }
  if (!state.on) {
    say('', 'Windows will now ask "Do you want to allow this app to make changes?". Choose Yes.',
      'It adds a separate, limited Windows account (srt-sandbox) that can only see the folder of the job it is doing.');
    const r = await installWindowsSandbox();
    if (!r.ok) {
      say('', r.why === 'cancelled' ? 'Nothing was changed, because the question was answered with No.' : `Windows couldn't set it up (${r.why}).`,
        'To try again, double-click "Turn on website jobs". The rest of Jarvis works without it.');
      return false;
    }
    say('', 'Checking that it really keeps things apart. This can take a minute...');
    state = await checkWindowsSandbox({ dataRoot: DATA_DIR, folders, logs });
  }
  if (!state.on) {
    say('', `It is set up, but it didn't pass Jarvis's check on this PC (${state.why}), so website jobs stay off.`, 'The rest of Jarvis works without it.');
    return false;
  }
  say('', 'Done. Jobs that run small programs are on.');
  if (state.git) say('Website jobs are on too. Start Jarvis to use them.');
  else say('Website jobs also need Git for Windows, a free program that keeps the save points:', '1. Get it from https://git-scm.com/download/win and click through with the usual choices.', '2. Then start Jarvis.');
  return true;
}

async function off() {
  say('', 'Windows will now ask "Do you want to allow this app to make changes?". Choose Yes.');
  const r = await removeWindowsSandbox({ folders });
  say('', r.ok ? 'Done. The limited account is gone, and website jobs are off.' : r.why === 'cancelled' ? 'Nothing was changed.' : `Windows couldn't remove it (${r.why}). Please try again.`);
  return r.ok;
}

if (!isWindows()) { say('This is only for Windows. On a Mac, nothing needs switching on.'); process.exit(1); }
process.exit(await (process.argv[2] === 'off' ? off() : on()) ? 0 : 1);
