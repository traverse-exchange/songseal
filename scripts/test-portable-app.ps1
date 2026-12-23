# Starts the portable app as a person would, copies what it unpacked, and checks it cleans up.
param([Parameter(Mandatory)][string]$Portable, [Parameter(Mandatory)][string]$CopyTo)
$ErrorActionPreference = "Stop"
$launcher = Start-Process -FilePath $Portable -PassThru
$app = $null
foreach ($attempt in 1..120) {
  $app = Get-Process -Name Songseal -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like "Songseal*" } | Select-Object -First 1
  if ($app) { break }
  Start-Sleep -Milliseconds 500
}
if (-not $app) {
  Get-Process -Name Songseal* | Format-Table Id, Path, MainWindowTitle -AutoSize | Out-String | Write-Host
  throw "The portable app did not open a window"
}
$unpacked = Split-Path $app.Path
if (-not $unpacked.StartsWith([IO.Path]::GetTempPath().TrimEnd("\"), [StringComparison]::OrdinalIgnoreCase)) {
  # A short 8.3 path can differ from the full one, so compare the real folders.
  $temp = (Get-Item $env:TEMP).FullName
  if (-not (Get-Item $unpacked).FullName.StartsWith($temp, [StringComparison]::OrdinalIgnoreCase)) { throw "Unexpected location: $unpacked" }
}
Copy-Item -Recurse $unpacked $CopyTo
[void]$app.CloseMainWindow()
if (-not $launcher.WaitForExit(60000)) { throw "The portable app did not close" }
Start-Sleep -Seconds 2
if (Test-Path (Join-Path $unpacked "Songseal.exe")) { throw "The portable app left its files in $unpacked" }
Write-Output "The portable app opened, closed and removed its files from $unpacked"
