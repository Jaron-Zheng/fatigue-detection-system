@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

set "REPO=https://github.com/Jaron-Zheng/fatigue-detection-system.git"
set "SITE=https://Jaron-Zheng.github.io/fatigue-detection-system/"

echo Publish main + gh-pages (%REPO%)
echo.

where git >nul 2>nul
if errorlevel 1 (
  echo [ERROR] git not found in PATH (https://git-scm.com/download/win)
  pause
  exit /b 1
)

rem Re-init if there is no valid HEAD yet.
git rev-parse --verify HEAD >nul 2>nul
if errorlevel 1 (
  if exist ".git" rmdir /s /q ".git"
  git init -b main
)
git config user.name "Jaron"
git config user.email "Jaron-Zheng@users.noreply.github.com"

echo [1/3] Updating precache list and committing main...
where node >nul 2>nul
if not errorlevel 1 node tools\gen-sw-precache.mjs
git add -A
git commit -m "chore: optimized fatigue detection system"
git remote remove origin >nul 2>nul
git remote add origin "%REPO%"

echo [2/3] Pushing main (use a GitHub PAT if prompted for password)...
git push --force origin main
if errorlevel 1 (
  echo.
  echo [ERROR] Failed to push main. Use a Personal Access Token instead of account password.
  pause
  exit /b 1
)

echo [3/3] Deploying web/ to gh-pages...
set "TMPDIR=%TEMP%\ghp_%RANDOM%%RANDOM%"
if exist "%TMPDIR%" rmdir /s /q "%TMPDIR%"
mkdir "%TMPDIR%"
robocopy "web" "%TMPDIR%" /E /NFL /NDL /NJH /NJS /NP >nul

pushd "%TMPDIR%"
git init -b gh-pages
git config user.name "Jaron"
git config user.email "Jaron-Zheng@users.noreply.github.com"
git add -A
git commit -m "deploy: GitHub Pages site"
git remote add origin "%REPO%"
git push --force origin gh-pages
set "RC=%errorlevel%"
popd

rmdir /s /q "%TMPDIR%"
if not "%RC%"=="0" (
  echo.
  echo [ERROR] Failed to push gh-pages.
  pause
  exit /b 1
)

echo.
echo Done. Pages URL (1-2 min): %SITE%
echo.
pause
endlocal
