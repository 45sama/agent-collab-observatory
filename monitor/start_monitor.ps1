param(
    [ValidateRange(1, 65535)]
    [int]$Port = 8765,
    [ValidateSet('classic', 'solar')]
    [string]$Ui = 'classic',
    [switch]$NoBrowser,
    [switch]$EnableShimSync
)

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$PythonCommand = Get-Command python -ErrorAction SilentlyContinue

if ($null -eq $PythonCommand) {
    Write-Error 'Python 3.12 was not found on PATH.'
    exit 2
}

$Arguments = @('-m', 'server.app', '--host', '127.0.0.1', '--port', [string]$Port, '--ui', $Ui)
if ($NoBrowser) {
    $Arguments += '--no-browser'
}
else {
    $Arguments += '--open-browser'
}
if ($EnableShimSync) {
    $Arguments += '--enable-shim-sync'
}

Push-Location -LiteralPath $ProjectRoot
try {
    & $PythonCommand.Source @Arguments
    $ResultCode = $LASTEXITCODE
}
finally {
    Pop-Location
}
if ($null -eq $ResultCode) {
    exit 0
}
exit $ResultCode
