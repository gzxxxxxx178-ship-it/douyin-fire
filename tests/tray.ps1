# Run in a dedicated STA process. No live profile or messaging is used.
param([switch]$InteractiveCheck)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$profileDir = Join-Path ([IO.Path]::GetTempPath()) ('shihuo-tray-' + [guid]::NewGuid())
$original = $env:LOCALAPPDATA
$child = $null
$duplicate = $null
$tray = $null
function Wait-TrayState([scriptblock] $Condition) {
  $until = [DateTime]::UtcNow.AddSeconds(35)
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
  $cacheDir=New-Item -ItemType Directory -Path (Join-Path $profileDir 'Shihuo')
  $version=(Get-Content -LiteralPath "$root/package.json" -Raw | ConvertFrom-Json).version
  if ($assembly.GetName().Version.ToString(3) -ne $version) {throw 'Tray version does not match package.json'}
  @{at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();version=$version} | ConvertTo-Json |
    Set-Content -LiteralPath (Join-Path $cacheDir.FullName 'updates.json')
  $tray = [Activator]::CreateInstance($type)
  $nativeNotify=$tray.Notify
  $script:notifications=[Collections.Generic.List[string]]::new()
  $tray.Notify=[Action[string,System.Windows.Forms.ToolTipIcon]]{param($text,$level) $script:notifications.Add($text)}
  $child = $type.GetField('node','NonPublic,Instance').GetValue($tray)
  $icon = $type.GetField('icon','NonPublic,Instance').GetValue($tray)
  Wait-TrayState { $icon.Visible -and $icon.Text.Contains('今日任务 0') }
  $colorField=$type.GetField('color','NonPublic,Instance')
  if($colorField.GetValue($tray) -ne 'gray' -or !$icon.Text.Contains('无计划')){throw 'Empty tray should be gray'}
  if (!$icon.Text.Contains('待机') -or !$child.StartInfo.CreateNoWindow -or $child.MainWindowHandle -ne 0) {
    throw 'Unexpected window or standby status'
  }
  $duplicate = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru -Environment @{LOCALAPPDATA=$profileDir}
  if (!$duplicate.WaitForExit(10000) -or $duplicate.ExitCode -ne 0) { throw 'Duplicate did not exit' }
  [System.Windows.Forms.Application]::DoEvents()
  if ($child.HasExited -or !$icon.Text.Contains('待机')) { throw 'Duplicate interrupted standby' }
  $worker=$type.GetField('node','NonPublic,Instance')
  $oldId=$child.Id
  $day=[DateTime]::UtcNow.AddHours(8).ToString('yyyy-MM-dd')
  $jobs=foreach ($n in 1,2) {
    $result=if($n -eq 1){'sent'}else{'skip'}
    @{id="0:1:10:$n"; name="example-$n"; message='example'; skip=$true; checked=$true; enabled=$true
      start='2099-01-01';time='09:30';lastRun=@{day=$day;kind=$result}}
  }
  @{jobs=$jobs;logs=@();days=@{'0:1:10:1'=$day;'0:1:10:2'=$day}} | ConvertTo-Json -Depth 6 |
    Set-Content -LiteralPath (Join-Path $cacheDir.FullName 'state.json')
  $child.Kill()
  Wait-TrayState {
    $replacement=$worker.GetValue($tray)
    $replacement -and $replacement.Id -ne $oldId -and $icon.Text.Contains('待机')
  }
  $child=$worker.GetValue($tray)
  Wait-TrayState { $icon.Text.Contains('已发送 1') -and $icon.Text.Contains('跳过 1') }
  if($colorField.GetValue($tray) -ne 'green' -or $icon.Text.Contains('example')){throw 'Wrong recovered status or personal details'}
  if ($child.HasExited -or $child.MainWindowHandle -ne 0) { throw 'Worker failed to recover' }
  $alerts=$type.GetField('alerts','NonPublic,Instance').GetValue($tray)
  if (!$alerts.ContainsKey('recovered')) { throw 'Recovery notification missing' }
  $receive=$type.GetMethod('Receive',[Reflection.BindingFlags]'NonPublic,Instance')
  $longBody='今日6000|已发送1000　跳过1000|待执行1000　失败1000|待核对1000　已处理1000|下次21:30'
  $receive.Invoke($tray,[object[]]@("stats:red:$longBody"))
  if($icon.Text.Length -ne 63 -or $icon.Text -cne ("拾火`n"+$longBody.Replace('|',"`n"))){throw 'Long tip truncated'}
  $receive.Invoke($tray,[object[]]@("stats:red:${longBody}0"))
  if($icon.Text.Length -ne 63 -or !$icon.Text.EndsWith('21:30')){throw 'Oversize tip accepted'}
  $tints=@{}
  foreach ($tone in 'green','red','gray','orange') {
    $receive.Invoke($tray,[object[]]@("stats:${tone}:今日任务 6|已发送 2  跳过 1|失败 1  待执行 2|下次 21:30"))
    if($colorField.GetValue($tray) -ne $tone -or !$icon.Text.Contains("下次 21:30") -or $icon.Text.Length -gt 63){throw 'Bad tray summary'}
    $bitmap=$icon.Icon.ToBitmap()
    try {$tints[$bitmap.GetPixel(9,18).ToArgb()]=$tone}finally{$bitmap.Dispose()}
  }
  if($tints.Count -ne 4){throw 'Flame colors did not change'}
  Write-Output 'Verified multiline tray summary, next time and four distinct icon colors.'
  foreach($kind in 'login','failed','uncertain','update') {
    $receive.Invoke($tray,[object[]]@("alert:$kind"))
    if (!$alerts.ContainsKey($kind)) { throw "Missing notification $kind" }
    $last=$alerts[$kind]
    $receive.Invoke($tray,[object[]]@("alert:$kind"))
    if($alerts[$kind] -ne $last){throw 'Repeated alert was not limited'}
  }
  Write-Output 'Recovered a killed worker. Notification dispatch and throttling passed.'
  if ($script:notifications.Count -ne 5) {throw 'Unexpected notification count'}
  $pause=$type.GetField('pause','NonPublic,Instance').GetValue($tray)
  $resume=$type.GetField('resume','NonPublic,Instance').GetValue($tray)
  $issues=$type.GetField('issues','NonPublic,Instance').GetValue($tray)
  if (!$pause.Enabled -or $resume.Enabled) {throw 'Unexpected initial control state'}
  $pause.PerformClick()
  Wait-TrayState { !$pause.Enabled -and $resume.Enabled -and $icon.Text.Contains('全暂停') }
  $resume.PerformClick()
  Wait-TrayState { $pause.Enabled -and !$resume.Enabled -and $icon.Text.Contains('已完成') }
  if ($child.HasExited -or !$icon.Text.Contains('待机')) {throw 'Tray action woke the panel'}
  if (Get-CimInstance Win32_Process -Filter ("ParentProcessId="+$child.Id+" AND Name='msedge.exe'")) {throw 'Unexpected browser'}
  $receive.Invoke($tray,[object[]]@('controls:1011000:2:1'))
  $rows=($issues.DropDownItems | Where-Object Available | ForEach-Object Text) -join ' '
  if ($rows -notmatch '需重新登录.*连接中断.*失败 2.*待核对 1' -or $rows -match 'example') {throw 'Issue menu summary incorrect'}
  $receive.Invoke($tray,[object[]]@('controls:1000000:0:0'))
  if($issues.Text -notmatch '暂无'){throw 'Old issues remained'}
  Write-Output 'Native menu paused and resumed schedules without Edge. Anonymous issue list passed.'
  # Advance only the watchdog counter on this isolated worker. A healthy pulse
  # must cancel recovery, and only consecutive missing pulses may replace it.
  $missing=$type.GetField('missingPulses','NonPublic,Instance')
  $watch=$type.GetMethod('CheckHealth',[Reflection.BindingFlags]'NonPublic,Instance')
  $missing.SetValue($tray,5)
  $watch.Invoke($tray,$null)
  if(!$alerts.ContainsKey('stalled') -or $child.HasExited){throw 'Stall warning missing'}
  $receive.Invoke($tray,[object[]]@('pulse'))
  if ($missing.GetValue($tray) -ne 0){throw 'Pulse not recognized'}
  $oldId=$child.Id
  $missing.SetValue($tray,7)
  $watch.Invoke($tray,$null)
  Wait-TrayState {
    $replacement=$worker.GetValue($tray)
    $replacement -and $replacement.Id -ne $oldId -and $icon.Text.Contains('已发送 1')
  }
  $child=$worker.GetValue($tray)
  if ($child.HasExited -or !$icon.Text.Contains('跳过 1')){throw 'Lost prior results'}
  Write-Output 'Watchdog warning, heartbeat reset, worker replacement and deduplication passed.'
  if ($InteractiveCheck) {
    $nativeNotify.Invoke('隔离测试通知，未向好友发送消息。',[System.Windows.Forms.ToolTipIcon]::Info)
    $icon.ContextMenuStrip.Items[1].PerformClick()
    Wait-TrayState { $icon.Text.Contains('管理页已打开') -and $icon.Text.Contains('已完成') }
    $edge=@(Get-CimInstance Win32_Process -Filter ("ParentProcessId="+$child.Id+" AND Name='msedge.exe'") |
      Where-Object {$_.CommandLine.Contains($profileDir)})
    if($edge.Count -ne 1){throw 'Expected one isolated Edge parent'}
    $panel=Get-Process -Id $edge[0].ProcessId
    Wait-TrayState { $panel.Refresh(); $panel.MainWindowTitle.Contains('拾火') }
    if (!$panel.CloseMainWindow()) {throw 'Panel did not close'}
    Wait-TrayState { $icon.Text.Contains('待机') -and $panel.HasExited }
    if ($child.HasExited) {throw 'Closing Edge ended the worker'}
    Write-Output 'Interactive tray passed. Native notification requested, panel opened and closed to standby.'
  }
  $icon.ContextMenuStrip.Items[$icon.ContextMenuStrip.Items.Count-1].PerformClick()
  Wait-TrayState { $child.HasExited }
  if ($child.ExitCode -ne 0) { throw 'Tray exit failed' }
  Wait-TrayState { !$icon.Visible }
  $history=Get-Content -LiteralPath (Join-Path $cacheDir.FullName 'lifecycle.log') -Raw
  if ($history -notmatch 'worker-exit' -or $history -notmatch 'worker-timeout' -or $history -notmatch 'exit-requested') { throw 'Missing exit reason' }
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
