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
  # Exercise real .lnk handling inside the test directory, never the user's Startup folder.
  $apply = $assembly.GetType('LoginStartup',$true).GetMethod('Apply')
  $shortcut = Join-Path $profileDir 'Shihuo.lnk'
  function Assert-StartupAction([string] $Action, [string] $Expected, [string] $Location = $root) {
    $state = $apply.Invoke($null,[string[]]@($profileDir,$Location,$Action))
    if ($state -ne $Expected) { throw "Unexpected $Action result $state, expected $Expected" }
  }
  Assert-StartupAction status off
  Assert-StartupAction enable missing $profileDir
  Assert-StartupAction enable on
  Assert-StartupAction enable on
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut($shortcut)
  if ($link.TargetPath -ne $exe -or $link.WorkingDirectory -ne $root -or $link.Arguments) { throw 'Unexpected login target' }
  $other = (New-Item -ItemType Directory -Path (Join-Path $profileDir '移动 目录')).FullName
  Copy-Item -LiteralPath $exe -Destination $other
  Assert-StartupAction status moved $other
  Assert-StartupAction enable on $other
  Assert-StartupAction status moved
  Assert-StartupAction disable off
  Assert-StartupAction disable off
  if (Test-Path -LiteralPath $shortcut) { throw 'Startup shortcut left after disable' }
  $link = $shell.CreateShortcut($shortcut)
  $link.TargetPath = $exe
  $link.Description = 'Foreign shortcut'
  $link.Save()
  $originalHash = (Get-FileHash -LiteralPath $shortcut).Hash
  Assert-StartupAction enable conflict
  Assert-StartupAction disable conflict
  if ((Get-FileHash -LiteralPath $shortcut).Hash -ne $originalHash) { throw 'Foreign shortcut changed' }
  Write-Output 'Login startup tests passed. Standby target, path change, disable and conflict handling verified.'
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
