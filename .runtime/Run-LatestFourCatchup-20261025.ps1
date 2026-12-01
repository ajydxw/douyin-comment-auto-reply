$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Split-Path -Parent $PSScriptRoot)
$nodeFile = Join-Path $env:ProgramFiles 'nodejs\node.exe'
$allProgressFile = Join-Path $PSScriptRoot 'all-videos-progress-20261030.json'
$configuration = Get-Content -LiteralPath 'auto-reply.config.json' -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $configuration.enabled) { exit 0 }
if ($configuration.video_scope -eq 'all') {
    & $nodeFile (Join-Path $PSScriptRoot 'reply-all-videos-20261030.cjs') >> (Join-Path $PSScriptRoot 'all-videos-20261030.log') 2>&1
    exit $LASTEXITCODE
}
if (Test-Path -LiteralPath $allProgressFile) {
    $allProgress = Get-Content -LiteralPath $allProgressFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($allProgress.status -eq 'running') {
        & $nodeFile (Join-Path $PSScriptRoot 'reply-all-videos-20261030.cjs') >> (Join-Path $PSScriptRoot 'all-videos-20261030.log') 2>&1
        exit $LASTEXITCODE
    }
    exit 0
}
$runnerOptions = @('--resume')
$newProgressFile = Join-Path $PSScriptRoot 'new-comments-progress-20261026.json'
if (Test-Path -LiteralPath $newProgressFile) {
    $newProgress = Get-Content -LiteralPath $newProgressFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($newProgress.prepared -gt 0 -and $newProgress.status -notin @('complete','complete_with_blocks')) { $runnerOptions += '--new-comments' }
}
& $nodeFile (Join-Path $PSScriptRoot 'reply-latest-four-20261025.cjs') @runnerOptions >> (Join-Path $PSScriptRoot 'latest-four-scheduled-20261025.log') 2>&1
exit $LASTEXITCODE
