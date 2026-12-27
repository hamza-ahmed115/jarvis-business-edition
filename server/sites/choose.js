// Settings → Websites → "Choose folder…": the Mac's own folder picker (a browser page can't learn a
// folder's path). Only returns the path the owner picked; nothing is read or copied here.

import { execFile } from 'node:child_process';
import { isWindows, runPowerShell } from '../windows.js';

const SCRIPT = 'POSIX path of (choose folder with prompt "Choose your website\'s folder. Jarvis copies it and never changes the original.")';

// Windows' own folder picker, in front of the browser (the small invisible window it belongs to is what puts it there).
const WINDOWS_SCRIPT = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true; $owner.ShowInTaskbar = $false; $owner.Opacity = 0; $owner.StartPosition = 'CenterScreen'
$owner.Show(); $owner.Activate()
$pick = New-Object System.Windows.Forms.FolderBrowserDialog
$pick.Description = "Choose your website's folder. Jarvis copies it and never changes the original."
$pick.ShowNewFolderButton = $false
if ($pick.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Write('picked:' + $pick.SelectedPath) } else { [Console]::Write('cancelled') }
$owner.Close()
`;

/** The same answers as chooseFolder, on Windows. */
export async function chooseFolderOnWindows({ powerShell = runPowerShell } = {}) {
  const r = await powerShell(WINDOWS_SCRIPT, {}, { timeoutMs: 5 * 60_000 });
  const said = r.stdout.trim();
  if (r.ok && said === 'cancelled') return { ok: false, cancelled: true };
  const folder = said.startsWith('picked:') ? said.slice(7) : '';
  return r.ok && /^[A-Za-z]:\\/.test(folder) ? { ok: true, folder } : { ok: false };
}

/** Resolves { ok: true, folder } or { ok: false, cancelled: true } or { ok: false }. */
export function chooseFolder({ execFileImpl = execFile } = {}) {
  if (isWindows()) return chooseFolderOnWindows();
  if (process.platform !== 'darwin') return Promise.resolve({ ok: false });
  return new Promise((resolve) => {
    execFileImpl('osascript', ['-e', SCRIPT], { timeout: 5 * 60_000 }, (err, stdout = '') => {
      if (err) { resolve(/-128|cancel/i.test(String(err.message || '')) ? { ok: false, cancelled: true } : { ok: false }); return; }
      const folder = String(stdout).trim().replace(/\/+$/, '');
      resolve(folder.startsWith('/') ? { ok: true, folder } : { ok: false });
    });
  });
}
