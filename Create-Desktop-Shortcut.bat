@echo off
rem ── Solo Hackathon OS — optional desktop shortcut ───────────────────────
cd /d "%~dp0"
title Create Desktop Shortcut

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$w = New-Object -ComObject WScript.Shell; " ^
  "$s = $w.CreateShortcut([IO.Path]::Combine($env:USERPROFILE, 'Desktop', 'Solo Hackathon OS.lnk')); " ^
  "$s.TargetPath = '%~dp0Start-Solo-Hackathon-OS.bat'; " ^
  "$s.WorkingDirectory = '%~dp0'; " ^
  "$s.IconLocation = 'shell32.dll,14'; " ^
  "$s.Description = 'Start Solo Hackathon OS'; " ^
  "$s.Save()"

if errorlevel 1 (
  echo Could not create the shortcut.
) else (
  echo Shortcut created on your Desktop: "Solo Hackathon OS"
)
pause
