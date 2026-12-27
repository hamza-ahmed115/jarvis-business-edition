@echo off
rem Double-click this file once to switch on website jobs and jobs that run small programs (Windows).
rem Keep this file plain ASCII with Windows line endings (CRLF), or Windows misreads it. tests/windows.test.js checks.
setlocal EnableExtensions DisableDelayedExpansion
title Jarvis - website jobs
cd /d "%~dp0"
if errorlevel 1 goto nofolder
if not exist "windows-sandbox\setup.mjs" goto nofolder

where node >nul 2>nul
if errorlevel 1 goto nonode
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 goto nonode

echo Website jobs run other people's code (the parts a website is built with), so Jarvis only
echo runs them in a locked-down space: a separate, limited Windows account.
echo Please close Jarvis first, if it is open.
echo.
echo   1 = Turn website jobs on
echo   2 = Take the locked-down space off this PC again
echo   3 = Do nothing
echo.
choice /C 123 /N /M "Press 1, 2 or 3: "
if errorlevel 3 goto end
if errorlevel 2 goto off

echo.
echo Downloading the locked-down space (about 20 MB)...
pushd "windows-sandbox"
call npm ci --ignore-scripts --no-audit --no-fund --loglevel=error
if errorlevel 1 goto nodownload
popd
node "windows-sandbox\setup.mjs" on
goto end

:off
if not exist "windows-sandbox\node_modules\@anthropic-ai\sandbox-runtime\package.json" goto notthere
node "windows-sandbox\setup.mjs" off
goto end

:notthere
echo.
echo There is nothing to take off: it was never switched on from this folder.
goto end

:nofolder
echo This file is not in the Jarvis folder.
echo Extract the whole zip first (right-click it, Extract All), then use the file inside the extracted folder.
goto end

:nonode
echo This needs a newer Node.js than the one on this PC (22.13 or later).
echo Go to https://nodejs.org, download the LTS version for Windows, open it and click through.
echo Then double-click this file again.
goto end

:nodownload
popd
echo.
echo It couldn't be downloaded. Check the internet connection, then double-click this file again.
goto end

:end
echo.
pause
