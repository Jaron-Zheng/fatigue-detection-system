# Pure ASCII so Windows PowerShell 5.1 works without a UTF-8 BOM.
[CmdletBinding()]
param(
  [ValidateRange(1, 65535)]
  [int]$Port = 5180,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
  Write-Host 'Node.js 18 or later is required. Install LTS from https://nodejs.org and try again.' -ForegroundColor Red
  exit 1
}

$ver = (& $node.Source --version).Trim()
$maj = [int]($ver.TrimStart('v').Split('.')[0])
if ($maj -lt 18) {
  Write-Host "Node.js 18 or later is required (current: $ver)." -ForegroundColor Red
  exit 1
}

$runArgs = @('tools/launch.js', '--port', $Port)
if ($NoBrowser.IsPresent) {
  $runArgs += '--no-open'
}

& $node.Source @runArgs
exit $LASTEXITCODE
