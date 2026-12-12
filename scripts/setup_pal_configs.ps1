[CmdletBinding()]
param(
    [switch]$ForceEnv
)

$ErrorActionPreference = 'Stop'
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$PalRoot = Join-Path $RepoRoot 'pal-mcp-server'
$PalRootPosix = $PalRoot -replace '\\', '/'
$VenvPython = Join-Path $PalRoot '.venv\Scripts\python.exe'
$PythonExe = if (Test-Path $VenvPython) { $VenvPython } else { 'python' }
$PythonExePosix = $PythonExe -replace '\\', '/'

$TemplatesDir = Join-Path $RepoRoot 'config-templates'
$CodexTarget = Join-Path $PalRoot 'custom_cli_clients\codex.json'
$EnvTarget = Join-Path $PalRoot '.env'
$McpOut = Join-Path $TemplatesDir 'mcp_config.local.json'

function Expand-Template([string]$SourcePath, [string]$DestPath) {
    $raw = Get-Content -Raw -Encoding UTF8 -Path $SourcePath
    $expanded = $raw.Replace('__PAL_ROOT__', $PalRootPosix).Replace('__PYTHON_EXE__', $PythonExePosix)
    $parent = Split-Path -Parent $DestPath
    if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($DestPath, $expanded, $utf8NoBom)
}

Expand-Template (Join-Path $TemplatesDir 'codex.example.json') $CodexTarget
Write-Host "[OK] Generated $CodexTarget"

Expand-Template (Join-Path $TemplatesDir 'mcp_config.example.json') $McpOut
Write-Host "[OK] Generated $McpOut (copy into your MCP client config)"

if ($ForceEnv -or -not (Test-Path $EnvTarget)) {
    Expand-Template (Join-Path $TemplatesDir '.env.example') $EnvTarget
    Write-Host "[OK] Created $EnvTarget (edit CUSTOM_API_KEY before using DeepSeek)"
} else {
    Write-Host "[SKIP] $EnvTarget already exists (pass -ForceEnv to overwrite)"
}

Write-Host ""
Write-Host "Next steps:"
Write-Host "  1. Create venv & install PAL deps inside pal-mcp-server/:"
Write-Host "       cd `"$PalRoot`"; python -m venv .venv; .\.venv\Scripts\pip install -r requirements.txt"
Write-Host "     Then re-run .\scripts\setup_pal_configs.ps1 so paths point to .venv\Scripts\python.exe."
Write-Host "  2. Paste config-templates\mcp_config.local.json into your IDE/Antigravity mcp_config.json."
Write-Host "  3. Launch the dashboard via .\scripts\start_monitor.bat (or .\monitor\start_monitor.ps1)."
