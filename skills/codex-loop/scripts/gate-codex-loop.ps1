#Requires -Version 7
[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Mandatory)][ValidateSet('check-config', 'capture-baseline', 'snapshot', 'assess', 'record-score', 'record-review', 'finalize', 'close-by-user')]
    [string]$Action,
    [string]$RunDir,
    [string]$BatchId,
    [string]$WorkDir,
    [switch]$MultiWorktree,
    [string]$SnapshotId,
    [string]$ScoreContextId,
    [string]$Task,
    [string]$AssessmentJson,
    [string]$ReviewJson,
    [string]$Reviewer,
    [string]$Model,
    [string]$Effort,
    [string]$Reason
)
$ErrorActionPreference = 'Stop'
$payload = @{ runDir = $RunDir; batchId = $BatchId; workDir = $WorkDir; multiWorktree = [bool]$MultiWorktree
    snapshotId = $SnapshotId; scoreContextId = $ScoreContextId; reason = $Reason }
if ($Reviewer) { $payload.reviewer = $Reviewer }
if ($PSBoundParameters.ContainsKey('Task')) { $payload.task = $Task }
if ($Model) { $payload.model = $Model }
if ($Effort) { $payload.effort = $Effort }
if ($PSBoundParameters.ContainsKey('AssessmentJson')) { $payload.assessment = ConvertFrom-Json -AsHashtable $AssessmentJson }
if ($PSBoundParameters.ContainsKey('ReviewJson')) { $payload.review = $ReviewJson }
& "$PSScriptRoot/lib/invoke-review-command.ps1" 'gate.mjs' $Action.ToLowerInvariant() $payload
exit $LASTEXITCODE
