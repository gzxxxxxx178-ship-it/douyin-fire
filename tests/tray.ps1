# Run in a dedicated STA process. No live profile or messaging is used.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$profileDir = Join-Path ([IO.Path]::GetTempPath()) ('shihuo-tray-' + [guid]::NewGuid())
$original = $env:LOCALAPPDATA
$child = $null
$duplicate = $null
$tray = $null
function Wait-TrayState([scriptblock] $Condition) {
  $until = [DateTime]::UtcNow.AddSeconds(12)
  do {
    [System.Windows.Forms.Application]::DoEvents()
    if (& $Condition) { return }
    Start-Sleep -Milliseconds 50
  } while ([DateTime]::UtcNow -lt $until)
  throw 'Tray did not reach the expected state'
}
try {
  $env:LOCALAPPDATA = (New-Item -ItemType Directory -Path $profileDir).FullName
  $exe = Join-Path $root 'Shihuo-Standby.exe'
  $assembly = [Reflection.Assembly]::LoadFile($exe)
  $type = $assembly.GetType('Tray',$true)
  $tray = [Activator]::CreateInstance($type)
  $child = $type.GetField('node','NonPublic,Instance').GetValue($tray)
  $icon = $type.GetField('icon','NonPublic,Instance').GetValue($tray)
  Wait-TrayState { $icon.Visible }
  if (!$icon.Text.Contains('待机') -or !$child.StartInfo.CreateNoWindow -or $child.MainWindowHandle -ne 0) {
    throw 'Unexpected window or standby status'
  }
  $duplicate = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru -Environment @{LOCALAPPDATA=$profileDir}
  if (!$duplicate.WaitForExit(10000) -or $duplicate.ExitCode -ne 0) { throw 'Duplicate did not exit' }
  [System.Windows.Forms.Application]::DoEvents()
  if ($child.HasExited -or !$icon.Text.Contains('待机')) { throw 'Duplicate interrupted standby' }
  $icon.ContextMenuStrip.Items[3].PerformClick()
  Wait-TrayState { $child.HasExited }
  if ($child.ExitCode -ne 0) { throw 'Tray exit failed' }
  Write-Output 'Tray smoke passed. No console window, duplicate closed, exit stopped the scheduler.'
} finally {
  if ($duplicate -and !$duplicate.HasExited) { $duplicate.Kill(); $duplicate.WaitForExit() }
  if ($child -and !$child.HasExited) {
    $child.StandardInput.Close()
    if (!$child.WaitForExit(5000)) { $child.Kill() }
  }
  if ($tray) { $tray.Dispose() }
  $env:LOCALAPPDATA = $original
  if ((Test-Path -LiteralPath $profileDir) -and (Split-Path $profileDir -Leaf) -match '^shihuo-tray-[0-9a-f-]{36}$' -and
      (Split-Path (Resolve-Path -LiteralPath $profileDir).Path) -eq [IO.Path]::GetTempPath().TrimEnd('\')) {
    Remove-Item -LiteralPath $profileDir -Recurse -Force
  }
}
