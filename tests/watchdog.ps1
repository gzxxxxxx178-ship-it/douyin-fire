# Optional real-time timeout test. No network, Windows input or personal profile.
param([guid]$RunId=[guid]::Empty)
$ErrorActionPreference='Stop'
if($RunId -eq [guid]::Empty) {
  # LoadFile locks the executable until its process exits. Clean up from the parent.
  $id=[guid]::NewGuid()
  $work=Join-Path ([IO.Path]::GetTempPath()) ("shihuo-watch-"+$id)
  $null=New-Item -ItemType Directory -Path $work
  try {
    & pwsh -NoProfile -STA -File $PSCommandPath -RunId $id
    if($LASTEXITCODE){throw 'Isolated watchdog test failed'}
  } finally {
    $path=(Resolve-Path -LiteralPath $work).Path
    if((Split-Path $path) -eq [IO.Path]::GetTempPath().TrimEnd('\') -and (Split-Path $path -Leaf) -eq ("shihuo-watch-"+$id)){
      Remove-Item -LiteralPath $path -Recurse -Force
    }
  }
  return
}
Add-Type -AssemblyName System.Windows.Forms
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$work=Join-Path ([IO.Path]::GetTempPath()) ('shihuo-watch-'+$RunId)
$profileDir=New-Item -ItemType Directory -Path "$work/Shihuo"
$original=$env:LOCALAPPDATA
$tray=$null
$worker=$null
try {
  $env:LOCALAPPDATA=$work
  Copy-Item -LiteralPath "$root/Shihuo-Standby.exe","$root/package.json","$root/src" -Destination $work -Recurse
  if(Test-Path -LiteralPath "$root/runtime/node.exe"){
    $null=New-Item -ItemType Directory -Path "$work/runtime"
    Copy-Item -LiteralPath "$root/runtime/node.exe" -Destination "$work/runtime"
  }
  $version=(Get-Content -LiteralPath "$work/package.json" -Raw | ConvertFrom-Json).version
  @{at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();version=$version} | ConvertTo-Json | Set-Content "$work/Shihuo/updates.json"
  # First launch of the disposable worker only. Simulate a blocked event loop.
  $fixture=@'
import {existsSync as exists,writeFileSync as mark} from 'node:fs'
if (!exists('blocked-once')) {
  mark('blocked-once','1')
  console.log('standby')
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,180000)
}
'@
  $source=Get-Content -LiteralPath "$work/src/main.js" -Raw
  Set-Content -LiteralPath "$work/src/main.js" -Value ($fixture+[Environment]::NewLine+$source)
  $file=[Reflection.Assembly]::LoadFile((Join-Path $work 'Shihuo-Standby.exe'))
  $type=$file.GetType('Tray',$true)
  $clock=[Diagnostics.Stopwatch]::StartNew()
  $tray=[Activator]::CreateInstance($type)
  $tray.Notify=[Action[string,System.Windows.Forms.ToolTipIcon]]{param($msg,$level)}
  $worker=$type.GetField('node','NonPublic,Instance')
  $initial=$worker.GetValue($tray).Id
  $missed=$type.GetField('missingPulses','NonPublic,Instance')
  $alerts=$type.GetField('alerts','NonPublic,Instance').GetValue($tray)
  $icon=$type.GetField('icon','NonPublic,Instance').GetValue($tray)
  $replaced=$false
  $exiting=$false
  while($clock.Elapsed.TotalSeconds -lt 175) {
    [System.Windows.Forms.Application]::DoEvents()
    $child=$worker.GetValue($tray)
    if(!$replaced -and $child -and $child.Id -ne $initial -and $icon.Text.Contains('今日任务 0')) {
      if(!$alerts.ContainsKey('stalled') -or !$alerts.ContainsKey('recovered')){throw 'Expected watchdog notifications'}
      if($clock.Elapsed.TotalSeconds -lt 115){throw 'Worker replaced too early'}
      $replaced=$true
      $recoveredAt=$clock.Elapsed.TotalSeconds
      $missed.SetValue($tray,2)
    }
    if($replaced -and !$exiting -and $missed.GetValue($tray) -eq 0) {
      $exiting=$true
      Write-Output ('Recovered after {0:F1}s, fresh worker heartbeat after {1:F1}s.' -f $recoveredAt,($clock.Elapsed.TotalSeconds-$recoveredAt))
      $items=$icon.ContextMenuStrip.Items
      $items[$items.Count-1].PerformClick()
    }
    if ($exiting -and !$icon.Visible -and $child.HasExited){break}
    Start-Sleep -Milliseconds 80
  }
  if(!$exiting -or $icon.Visible){throw 'Recovery or graceful exit timed out'}
} finally {
  if($tray) {
    $child=$worker.GetValue($tray)
    if($child -and !$child.HasExited){$child.StandardInput.Close();if(!$child.WaitForExit(4000)){$child.Kill();$child.WaitForExit()}}
    $tray.Dispose()
  }
  $env:LOCALAPPDATA=$original
}
