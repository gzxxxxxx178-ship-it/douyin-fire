$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$node = (Get-Command node.exe).Source
$license = Join-Path (Split-Path $node) 'LICENSE'
if (!(Test-Path $license)) { throw 'Node.js LICENSE missing' }
if ((& $node -p 'process.arch') -ne 'x64') { throw 'x64 Node.js required' }
$dist = New-Item -ItemType Directory -Force 'dist'
$stage = Join-Path $dist.FullName ('stage-' + [guid]::NewGuid())
$root = Join-Path $stage 'Shihuo'
New-Item -ItemType Directory "$root/runtime","$root/node_modules" | Out-Null
Copy-Item -LiteralPath $node,$license -Destination "$root/runtime"
Copy-Item -LiteralPath 'node_modules/playwright-core' -Destination "$root/node_modules" -Recurse
# Keep exports, profiles and ad-hoc screenshots out even in a non-Git checkout.
$files=@{
  ui='accounts.js','app.js','management.js','theme.js','fire.svg','index.html','style.css'
  src='accounts.js','fleet.js','backups.js','domain.js','plans.js','batch.js','execution.js','recovery.js','history.js','migration.js','chat.js','desktop.js','main.js','progress.js','scheduler.js','updates.js'
  docs='README.md','panel.png','dark.png','roadmap.md'
  server='README.md'
  design='architecture.md'
  tests='accounts.test.js','chat.html','management.test.js','progress.test.js','recovery-ui.test.js','resilience.test.js','scheduler.test.js','standby.test.js','tray.ps1','ui.test.js','updates.test.js','watchdog.ps1'
  scripts='LoginStartup.cs','Tray.cs','build-tray.cmd','demo.js','measure-tray.ps1','measure.js','package.ps1','smoke.js','start.cmd'
}
foreach($folder in $files.Keys) {
  $target=New-Item -ItemType Directory -Path (Join-Path $root $folder)
  foreach($file in $files[$folder]) {
    Copy-Item -LiteralPath (Join-Path $folder $file) -Destination $target.FullName
  }
}
Copy-Item -LiteralPath 'README.md','package.json','package-lock.json','启动拾火.cmd','省内存启动.cmd' -Destination $root
& "$root/scripts/build-tray.cmd"
if ($LASTEXITCODE -ne 0) { throw 'Tray launcher build failed' }
# Normalize build time in our two unsigned launchers as well as ZIP entries.
foreach($name in 'Shihuo.exe','Shihuo-Standby.exe') {
  $file=Join-Path $root $name
  $image=[IO.File]::ReadAllBytes($file)
  $offset=[BitConverter]::ToInt32($image,60)
  if([BitConverter]::ToUInt32($image,$offset) -ne 0x4550){throw 'Invalid launcher'}
  [BitConverter]::GetBytes([uint32]946684800).CopyTo($image,$offset+8)
  [IO.File]::WriteAllBytes($file,$image)
}
$zip = Join-Path $dist.FullName 'Shihuo-win-x64.zip'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$temp = "$stage.zip"
# Keep local file modification times out of the public archive.
Get-ChildItem -LiteralPath $root -File -Force -Recurse | ForEach-Object {
  $_.LastWriteTime = [datetime]::new(2000,1,1)
}
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $temp, 'Optimal', $false)
$verify = Join-Path $dist.FullName ('verify-' + [guid]::NewGuid())
[IO.Compression.ZipFile]::ExtractToDirectory($temp, $verify)
Push-Location "$verify/Shihuo"
try {
  & './启动拾火.cmd' --smoke
  if ($LASTEXITCODE -ne 0) { throw 'Smoke test failed' }
  & pwsh -NoProfile -STA -File './tests/tray.ps1'
  if ($LASTEXITCODE -ne 0) { throw 'Tray test failed' }
} finally { Pop-Location }
Move-Item -LiteralPath $temp -Destination $zip -Force
foreach ($item in @($stage,$verify)) {
  $resolved = (Resolve-Path -LiteralPath $item).Path
  if ((Split-Path $resolved) -ne $dist.FullName -or (Split-Path $resolved -Leaf) -notmatch '^(stage|verify)-[0-9a-f-]{36}$') { throw 'Unexpected staging directory' }
  Remove-Item -LiteralPath $resolved -Recurse -Force
}
Get-Item $zip | Select-Object FullName,Length
