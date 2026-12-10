$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$version = [regex]::Match((Get-Content GriefToBan/mod.hjson -Raw), '(?m)^\s*version:\s*"([^"]+)"').Groups[1].Value
if (!$version) { throw 'Missing mod version' }
python -X utf8 tools/package_gtb.py
if ($LASTEXITCODE -ne 0) { throw 'Package build failed' }
$root = New-Item -ItemType Directory (Join-Path ([IO.Path]::GetTempPath()) ("gtb-package-" + [guid]::NewGuid()))
$delivery = Join-Path $root.FullName delivery
$import = Join-Path $root.FullName import
$mods = Join-Path $root.FullName mods
Expand-Archive "out/_dist/GTB-$version.zip" $delivery
Expand-Archive "out/_dist/GriefToBan-$version.zip" $import
$installer = Get-ChildItem $delivery -Recurse -Filter install.ps1
if (@($installer).Count -ne 1) { throw 'Expected one installer' }
$importMod = $import
if (!(Test-Path (Join-Path $importMod mod.hjson))) { throw 'Invalid import archive layout' }
& $installer.FullName -ModsPath $mods
$installedMod = Join-Path $mods GriefToBan
$expected = Get-ChildItem (Join-Path $installer.Directory.FullName mod/GriefToBan) -File -Recurse
foreach ($entry in $expected) {
    $relative = [IO.Path]::GetRelativePath((Join-Path $installer.Directory.FullName mod/GriefToBan), $entry.FullName)
    $hash = (Get-FileHash -LiteralPath $entry.FullName).Hash
    foreach ($copy in $importMod, $installedMod) {
        if ((Get-FileHash -LiteralPath (Join-Path $copy $relative)).Hash -ne $hash) {
            throw "Archive or installation mismatch: $relative"
        }
    }
}
& (Join-Path $installer.Directory.FullName uninstall.ps1) -ModsPath $mods
if (Test-Path $installedMod) { throw 'Uninstall left the disposable mod installed' }
Write-Host "Both package forms and disposable install/uninstall passed in $root"
