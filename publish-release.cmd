@echo off
rem ---------------------------------------------------------------------------
rem  Convo Insight - one-click release upload (ASCII only; cmd reads file as OEM)
rem  Double-click to publish the current version, or pass args:
rem      publish-release.cmd --dry-run
rem      publish-release.cmd --notes "what changed"
rem      publish-release.cmd --tag v0.4.1
rem  Token: %USERPROFILE%\.tauri\github-token (one line, never commit it)
rem  Chinese output comes from node; chcp makes it readable in this window.
rem ---------------------------------------------------------------------------
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "NODE_USE_ENV_PROXY=1"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [ERROR] node not found. Install Node.js or add it to PATH.
  if "%~1"=="" pause
  exit /b 1
)

node "scripts\publish-github-release.mjs" %*
set "CODE=%ERRORLEVEL%"

echo.
if "%CODE%"=="0" (
  echo [OK] exit code 0.
) else (
  echo [FAILED] exit code %CODE%, see the message above.
)

if "%~1"=="" pause
exit /b %CODE%
