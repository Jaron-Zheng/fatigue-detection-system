@echo off
chcp 65001 >nul 2>&1
setlocal
cd /d "%~dp0"
title Driver Fatigue Detection System

rem Keep this file ASCII-only so cmd.exe on GBK Windows will not choke.
where node >nul 2>&1
if errorlevel 1 goto no_node

set "nodever=unknown"
for /f "delims=" %%i in ('node -e "process.stdout.write(process.versions.node)"') do set "nodever=%%i"
echo.
echo [OK] Node.js v%nodever%
echo URL: http://127.0.0.1:5180/
echo.

if exist "tools\launch.js" (
  node "tools\launch.js"
) else (
  echo tools\launch.js not found, falling back to server\server.js...
  node "server\server.js"
)

set "rc=%errorlevel%"
if "%rc%"=="0" goto ok_exit

echo.
echo Exited with code %rc%. Check the error above and try again.
echo.
pause
endlocal & exit /b %rc%

:no_node
echo.
echo [ERROR] Node.js not found in PATH.
echo Install Node.js 18 LTS or newer from https://nodejs.org/ and run this again.
echo.
pause
endlocal & exit /b 1

:ok_exit
endlocal
