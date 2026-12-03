#Requires -Version 7
[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Mandatory)][ValidateSet('show', 'set-concurrency', 'set-gate', 'set-reviewer', 'set-default', 'enable-reviewer', 'disable-reviewer', 'remove-reviewer', 'clear', 'doctor')]
    [string]$Action,
    [string]$Reviewer,
    [string]$ReviewerJson,
    [int]$MaxConcurrency,
    [bool]$Enabled,
    [int]$Threshold,
    [int]$HighRiskFloor,
    [string]$AssessorModel
)
$ErrorActionPreference = 'Stop'
$gate = @{}
foreach ($field in @{ Enabled = 'enabled'; Threshold = 'threshold'; HighRiskFloor = 'high_risk_floor'; AssessorModel = 'assessor_model' }.GetEnumerator()) {
    if ($PSBoundParameters.ContainsKey($field.Key)) { $gate[$field.Value] = $PSBoundParameters[$field.Key] }
}
$payload = @{ gate = $gate; reviewer = $(if ($Reviewer) { $Reviewer } else { $null }) }
if ($PSBoundParameters.ContainsKey('MaxConcurrency')) { $payload.max_concurrency = $MaxConcurrency }
if ($PSBoundParameters.ContainsKey('ReviewerJson')) { $payload.settings = ConvertFrom-Json -AsHashtable $ReviewerJson }
& "$PSScriptRoot/lib/invoke-review-command.ps1" 'config.mjs' $Action.ToLowerInvariant() $payload
exit $LASTEXITCODE
