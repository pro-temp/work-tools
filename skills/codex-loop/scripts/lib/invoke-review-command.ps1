#Requires -Version 7
param([string]$Module, [string]$Action, [hashtable]$Payload)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$runtime = if ($node) { $node.Source } else { Join-Path $env:APPDATA 'Antigravity\bin\agy-node.cmd' }
$Payload | ConvertTo-Json -Compress -Depth 20 | & $runtime (Join-Path $PSScriptRoot $Module) $Action
exit $LASTEXITCODE
