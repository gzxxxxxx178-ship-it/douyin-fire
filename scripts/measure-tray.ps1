# Run from the source checkout. Both versions use the same measurement entry point.
param([ValidateRange(3,15)][int]$Rounds=7,[ValidateRange(4,90)][int]$WarmupSeconds=20)
$ErrorActionPreference='Stop'
$repo=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $repo
$base='a692c33779e87d5d876066d6ce47f16286de4d29'
$parent=(New-Item -ItemType Directory -Path 'test-results' -Force).FullName
$root=Join-Path $parent ('tray-memory-'+[guid]::NewGuid())
$null=New-Item -ItemType Directory -Path $root
$versions=@('baseline','candidate')
$data=@()
function Get-Median($Values) {
  $v=@($Values | Sort-Object)
  return ($v[[math]::Floor(($v.Count-1)/2)]+$v[[math]::Floor($v.Count/2)])/2
}
try {
  git archive --format=zip --output="$root/baseline.zip" $base src scripts/Tray.cs scripts/LoginStartup.cs package.json
  if ($LASTEXITCODE) { throw 'Cannot export v0.5.1' }
  [IO.Compression.ZipFile]::ExtractToDirectory("$root/baseline.zip","$root/baseline")
  $null=New-Item -ItemType Directory "$root/candidate/scripts"
  Copy-Item -LiteralPath 'src','package.json' -Recurse -Destination "$root/candidate"
  Copy-Item -LiteralPath 'scripts/Tray.cs','scripts/LoginStartup.cs' -Destination "$root/candidate/scripts"
  # Same WinForms tray, worker and event loop. Expose worker PID and exit via
  # the actual tray command so no notification icons or workers are orphaned.
  @'
using System;
using System.IO;
using System.Reflection;
using System.Windows.Forms;
class Meter {
    [STAThread] static void Main() {
        if (Path.GetFullPath(Environment.GetEnvironmentVariable("LOCALAPPDATA"))!=Directory.GetCurrentDirectory()) throw new Exception("Not an isolated run");
        Application.EnableVisualStyles();
        using(var tray=new Tray())
        using(var timer=new Timer()) {
            var flags=BindingFlags.NonPublic|BindingFlags.Instance;
            var icon=(NotifyIcon)typeof(Tray).GetField("icon",flags).GetValue(tray);
            var child=(System.Diagnostics.Process)typeof(Tray).GetField("node",flags).GetValue(tray);
            int ticks=0;
            timer.Interval=250;
            timer.Tick+=delegate {
                if (++ticks==4 && icon.Visible) File.WriteAllText("worker.id",child.Id.ToString());
                if (ticks>=520 || File.Exists("finish")) {
                    timer.Stop();
                    var items=icon.ContextMenuStrip.Items;
                    items[items.Count-1].PerformClick();
                }
            };
            timer.Start();
            Application.Run(tray);
        }
    }
}
'@ | Set-Content -LiteralPath "$root/Meter.cs"
  foreach($v in $versions) {
    $p=Join-Path $root $v
    & "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /codepage:65001 /target:winexe /optimize+ /main:Meter "/out:$p\Shihuo-Standby.exe" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:Microsoft.CSharp.dll "$root\Meter.cs" "$p\scripts\Tray.cs" "$p\scripts\LoginStartup.cs"
    if($LASTEXITCODE){throw 'Compiler failed'}
  }
  $jobs=1..12 | ForEach-Object {
    @{id="0:1:10:$_";name="sample-$_";message='example';time='21:30';enabled=$true;checked=$true;skip=$true;start='2099-01-01'}
  }
  # Every test job is future-dated. Do not open Edge, perform real tasks or fetch releases.
  for($i=0;$i -lt $Rounds;$i++) {
    $instances=@{}
    try {
      foreach ($k in 0,1) {
        $v=$versions[($k+$i)%2]
        $work=Join-Path $root "$v-$i"
        $profile=(New-Item -ItemType Directory -Path "$work/Shihuo").FullName
        @{jobs=$jobs;logs=@();days=@{}} | ConvertTo-Json -Depth 5 -Compress | Set-Content "$profile/state.json"
        @{at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();version='0.5.1'} | ConvertTo-Json | Set-Content "$profile/updates.json"
        # Use a warm profile after migration. No snapshot writes during idle sampling.
        $backup=New-Item -ItemType Directory -Path "$profile/backups"
        $settings=@($jobs | ForEach-Object { @{name=$_.name;message=$_.message;id=$_.id;time=$_.time;skip=$true} })
        @{seq=1;jobs=$settings} | ConvertTo-Json -Depth 5 -Compress | Set-Content (Join-Path $backup.FullName 'plans-1.json')
        $instances[$v]=Start-Process -FilePath "$root/$v/Shihuo-Standby.exe" -WindowStyle Hidden -WorkingDirectory $work -Environment @{LOCALAPPDATA=$work} -PassThru
      }
      Start-Sleep -Seconds $WarmupSeconds
      foreach ($v in $versions) {
        $work=Join-Path $root "$v-$i"
        $workerId=[int](Get-Content "$work/worker.id" -Raw)
        $worker=Get-Process -Id $workerId
        if($worker.ProcessName -ne 'node' -or $instances[$v].HasExited){throw 'No worker'}
        if(Get-CimInstance Win32_Process -Filter "ParentProcessId=$workerId AND Name='msedge.exe'"){throw 'Unexpected browser'}
        $instances[$v+'Node']=$worker
      }
      foreach ($sample in 1..5) {
        foreach ($v in $versions) {
          $a=$instances[$v];$b=$instances[$v+'Node']
          $a.Refresh();$b.Refresh()
          if($a.HasExited -or $b.HasExited){throw 'Process exited during sampling'}
          $data+=[pscustomobject]@{Version=$v;Round=$i;Tray=$a.PrivateMemorySize64/1MB;Worker=$b.PrivateMemorySize64/1MB;
            Private=($a.PrivateMemorySize64+$b.PrivateMemorySize64)/1MB;Working=($a.WorkingSet64+$b.WorkingSet64)/1MB}
        }
        Start-Sleep -Milliseconds 400
      }
    } finally {
      foreach ($v in $versions) {
        if ($instances[$v]) {
          Set-Content -LiteralPath "$root/$v-$i/finish" -Value 'exit'
          if(!$instances[$v].WaitForExit(10000)){throw 'Test tray did not exit'}
        }
      }
    }
  }
  foreach ($v in $versions) {
    $s=@($data | Where-Object Version -eq $v)
    [pscustomobject]@{Version=$v;Samples=$s.Count;TrayMiB=Get-Median $s.Tray;WorkerMiB=Get-Median $s.Worker;
      PrivateMiB=Get-Median $s.Private;WorkingMiB=Get-Median $s.Working;
      PerRound=($s | Group-Object Round | ForEach-Object {Get-Median $_.Group.Private}) -join ', '}
  }
} finally {
  $resolved=(Resolve-Path -LiteralPath $root).Path
  if((Split-Path $resolved) -ne $parent -or (Split-Path $resolved -Leaf) -notmatch '^tray-memory-[0-9a-f-]{36}$'){throw 'Unexpected test path'}
  Remove-Item -LiteralPath $resolved -Recurse -Force
}
