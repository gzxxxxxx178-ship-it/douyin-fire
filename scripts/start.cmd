@echo off
setlocal
cd /d "%~dp0.."
set "LAUNCHER=Shihuo.exe"
if "%~1"=="--standby" set "LAUNCHER=Shihuo-Standby.exe"
if not exist "runtime\node.exe" if not exist "node_modules\playwright-core\package.json" (
  call npm ci --ignore-scripts --no-audit --no-fund
  if errorlevel 1 goto failure
)
if "%~1"=="--smoke" goto smoke
if not exist "%LAUNCHER%" call scripts\build-tray.cmd
if not exist "%LAUNCHER%" goto failure
start "" "%~dp0..\%LAUNCHER%"
if errorlevel 1 goto failure
exit /b 0
:smoke
if exist "runtime\node.exe" (
  "runtime\node.exe" scripts\smoke.js
) else (
  node scripts\smoke.js
)
exit /b %errorlevel%
:failure
echo Cannot start Shihuo. Check Node.js, .NET Framework and folder permissions.
if not "%~1"=="--smoke" pause
exit /b 1
