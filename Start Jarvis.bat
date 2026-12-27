@echo off
rem Double-click this file to start Jarvis on Windows. Keep the window open while you use it.
rem Keep this file plain ASCII with Windows line endings (CRLF), or Windows misreads it. tests/windows.test.js checks.
setlocal EnableExtensions DisableDelayedExpansion
title Jarvis
cd /d "%~dp0"
if errorlevel 1 goto nofolder
if not exist "server\index.js" goto nofolder

where node >nul 2>nul
if errorlevel 1 goto nonode
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>20||(a===20&&b>=12)?0:1)"
if errorlevel 1 goto oldnode

rem First start, or a newer Jarvis copied over an older one: fetch Jarvis's helper packages into this folder (not
rem system-wide). Each one must be here in the exact version package.json asks for.
node -e "const fs=require('fs');const w=JSON.parse(fs.readFileSync('package.json','utf8')).dependencies;for(const n in w)if(JSON.parse(fs.readFileSync('node_modules/'+n+'/package.json','utf8')).version!==w[n])process.exit(1)" >nul 2>nul
if not errorlevel 1 goto start
echo Getting Jarvis ready. This can take a few minutes...
call npm install --no-audit --no-fund --loglevel=error
if errorlevel 1 goto nodownload

:start
node "server\index.js"
echo.
echo Jarvis has stopped. To use it again, double-click Start Jarvis.
goto end

:nofolder
echo Jarvis couldn't start: this file is not in the Jarvis folder.
echo.
echo What to do:
echo 1. If you opened the zip without extracting it: close this window, right-click the zip and choose Extract All.
echo 2. Open the extracted jarvis-business-edition folder and double-click Start Jarvis there.
goto end

:nonode
echo Jarvis couldn't start.
echo Node.js isn't installed on this PC (Jarvis needs it to run).
echo.
echo What to do:
echo 1. Go to https://nodejs.org, download the LTS version for Windows, open it and click through.
echo 2. Then double-click Start Jarvis again.
goto end

:oldnode
echo Jarvis couldn't start: the Node.js on this PC is too old.
echo.
echo What to do:
echo 1. Go to https://nodejs.org, download the LTS version for Windows, open it and click through.
echo 2. Then double-click Start Jarvis again.
goto end

:nodownload
echo.
echo Jarvis couldn't start: it couldn't download what it needs.
echo Check the internet connection, then double-click Start Jarvis again.
goto end

:end
echo.
pause
