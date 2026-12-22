@echo off
rem ── Solo Hackathon OS — graceful stop ───────────────────────────────────
cd /d "%~dp0"
title Stop Solo Hackathon OS

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js is not installed — nothing to stop.
  pause
  exit /b 1
)

node scripts\launch.mjs --stop
pause
