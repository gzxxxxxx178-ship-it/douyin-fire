@echo off
setlocal
cd /d "%~dp0.."
"%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /codepage:65001 /target:winexe /optimize+ /out:Shihuo.exe /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:Microsoft.CSharp.dll scripts\Tray.cs scripts\LoginStartup.cs
if errorlevel 1 exit /b 1
copy /y Shihuo.exe Shihuo-Standby.exe >nul
exit /b %errorlevel%
