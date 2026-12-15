@echo off
cd /d "%~dp0"
if exist ".venv\Scripts\python.exe" goto run
where py.exe >nul 2>nul
if errorlevel 1 (
  python -m venv .venv || exit /b 1
) else (
  py -3 -m venv .venv || exit /b 1
)
:run
if not defined DEMO_EMAIL set "DEMO_EMAIL=test@bk.ru"
if not defined DEMO_PASSWORD set "DEMO_PASSWORD=ghjif0909"
".venv\Scripts\python.exe" -m pip install --disable-pip-version-check -r requirements.txt || exit /b 1
".venv\Scripts\python.exe" main.py
