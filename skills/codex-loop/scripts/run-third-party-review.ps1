#Requires -Version 7
[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Mandatory)][string]$WorkDir,
    [Parameter(Mandatory)][string]$RunDir,
    [string]$Reviewer,
    [string]$SnapshotId,
    [string]$Task,
    [string]$Appeal,
    [string]$Model,
    [string]$Effort
)
$ErrorActionPreference = 'Stop'
$payload = @{ workDir = $WorkDir; runDir = $RunDir; task = $Task; appeal = $Appeal }
if ($Reviewer) { $payload.reviewer = $Reviewer }
if ($SnapshotId) { $payload.snapshotId = $SnapshotId }
if ($Model) { $payload.model = $Model }
if ($Effort) { $payload.effort = $Effort }
& "$PSScriptRoot/lib/invoke-review-command.ps1" 'third-party-runner.mjs' 'review' $payload
exit $LASTEXITCODE
