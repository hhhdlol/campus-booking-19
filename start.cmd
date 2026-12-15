@echo off
cd /d "%~dp0"
where node.exe >nul 2>nul
if not errorlevel 1 (
  set "runtime=node.exe"
) else (
  for /f "delims=" %%i in ('powershell -NoProfile -Command "Get-AppxPackage OpenAI.CodexPrimaryRuntime* | ForEach-Object {Join-Path $_.InstallLocation 'dependencies\node\bin\node.exe'} | Where-Object {Test-Path $_} | Select-Object -First 1"') do set "runtime=%%i"
)
if not defined runtime (
  echo Install Node.js 24 from https://nodejs.org/
  pause
  exit /b 1
)
echo Open http://127.0.0.1:3000
"%runtime%" server.js
pause
