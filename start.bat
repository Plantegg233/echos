@echo off
setlocal
title Echos - local record archive
cd /d "%~dp0"

rem --- Locate Node.js: PATH first, then common install locations, then the
rem     bundled DSH runtime used on this machine (no global install needed).
set "NODE_EXE="
for %%I in (node.exe) do if not "%%~$PATH:I"=="" set "NODE_EXE=%%~$PATH:I"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE if exist "%USERPROFILE%\.dsh\dsh-runtimes\dsh-next-primary-runtime\dependencies\node\bin\node.exe" set "NODE_EXE=%USERPROFILE%\.dsh\dsh-runtimes\dsh-next-primary-runtime\dependencies\node\bin\node.exe"

if not defined NODE_EXE goto no_node

rem --- If Echos is already serving on 4173, just open it instead of starting a
rem     second server that would fail with "port in use". (Node's fetch ignores
rem     the dead proxy environment variables on this machine.)
"%NODE_EXE%" -e "fetch('http://127.0.0.1:4173/api/health').then(function(r){return r.text()}).then(function(t){process.exit(t.indexOf('echos-netease-proxy')!==-1?0:1)}).catch(function(){process.exit(1)})" >nul 2>nul
if not errorlevel 1 goto already_running

echo.
echo   Starting Echos local record server...
echo   Browser: http://127.0.0.1:4173
echo   Press Ctrl+C to stop.
echo.
if not defined ECHOS_NO_BROWSER start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Milliseconds 1400; Start-Process 'http://127.0.0.1:4173'"
"%NODE_EXE%" server.mjs
if errorlevel 1 (
  echo.
  echo   The server exited unexpectedly. See the message above.
  echo   If the port is already in use, open http://127.0.0.1:4173 in your browser.
  pause
)
endlocal
exit /b 0

:already_running
echo.
echo   Echos is already running: http://127.0.0.1:4173
echo.
if not defined ECHOS_NO_BROWSER start "" "http://127.0.0.1:4173"
ping -n 2 127.0.0.1 >nul
endlocal
exit /b 0

:no_node
echo.
echo  [!] Node.js was not found. Install Node.js 20+ and run this file again.
echo      Opening the offline edition ^(sample shelf works, search needs the server^)...
echo.
if not defined ECHOS_NO_BROWSER start "" "%~dp0index.html"
pause
endlocal
exit /b 1
