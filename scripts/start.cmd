@echo off
setlocal
cd /d "%~dp0.."
set "ENTRY=src\main.js"
set "MODE="
if "%~1"=="--standby" set "MODE=--standby"
if "%~1"=="--smoke" set "ENTRY=scripts\smoke.js"
if exist "runtime\node.exe" (
  "runtime\node.exe" "%ENTRY%" %MODE%
) else (
  if not exist "node_modules\playwright-core\package.json" call npm ci --ignore-scripts --no-audit --no-fund
  node "%ENTRY%" %MODE%
)
set "RESULT=%errorlevel%"
if not "%RESULT%"=="0" if not "%~1"=="--smoke" pause
exit /b %RESULT%
