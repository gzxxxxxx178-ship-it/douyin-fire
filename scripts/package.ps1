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
Copy-Item -LiteralPath 'ui','src','docs','design','tests','scripts','README.md','package.json','package-lock.json','启动拾火.cmd','省内存启动.cmd' -Destination $root -Recurse
& "$root/scripts/build-tray.cmd"
if ($LASTEXITCODE -ne 0) { throw 'Tray launcher build failed' }
$zip = Join-Path $dist.FullName 'Shihuo-win-x64.zip'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$temp = "$stage.zip"
# Keep local file modification times out of the public archive.
Get-ChildItem -LiteralPath $root -File -Force -Recurse | ForEach-Object {
  $_.LastWriteTime = [datetime]::new(2000,1,1)
}
[IO.Compression.ZipFile]::CreateFromDirectory($stage, $temp, 'Optimal', $false)
Move-Item -LiteralPath $temp -Destination $zip -Force
$verify = Join-Path $dist.FullName ('verify-' + [guid]::NewGuid())
[IO.Compression.ZipFile]::ExtractToDirectory($zip, $verify)
Push-Location "$verify/Shihuo"
try {
  & './启动拾火.cmd' --smoke
  if ($LASTEXITCODE -ne 0) { throw 'Smoke test failed' }
  & pwsh -NoProfile -STA -File './tests/tray.ps1'
  if ($LASTEXITCODE -ne 0) { throw 'Tray test failed' }
} finally { Pop-Location }
foreach ($item in @($stage,$verify)) {
  $resolved = (Resolve-Path -LiteralPath $item).Path
  if ((Split-Path $resolved) -ne $dist.FullName -or (Split-Path $resolved -Leaf) -notmatch '^(stage|verify)-[0-9a-f-]{36}$') { throw 'Unexpected staging directory' }
  Remove-Item -LiteralPath $resolved -Recurse -Force
}
Get-Item $zip | Select-Object FullName,Length
