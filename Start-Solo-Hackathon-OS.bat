@echo off
rem ── Solo Hackathon OS — one-click launcher ──────────────────────────────
rem Double-click to start the app. Closing this window stops it.
cd /d "%~dp0"
title Solo Hackathon OS

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo   Node.js is not installed.
  echo   Solo Hackathon OS needs Node.js 22.5 or newer.
  echo   Get it from https://nodejs.org ^(choose the LTS release^), then
  echo   double-click this file again.
  echo.
  pause
  exit /b 1
)

node scripts\launch.mjs %*
if errorlevel 1 (
  echo.
  echo   Startup failed — see the message above.
  pause
)
