param([switch]$Preview, [switch]$ShowBrowser, [ValidateSet('douyin','xiaohongshu')][string]$Platform = 'douyin')
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$env:PYTHONUTF8 = '1'
if ($Platform -eq 'douyin' -and -not $Preview) {
    $configuration = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'auto-reply.config.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($configuration.video_scope -eq 'all') {
        if (-not $configuration.enabled) { exit 0 }
        & (Join-Path $PSScriptRoot '.runtime\Run-LatestFourCatchup-20261025.ps1')
        exit $LASTEXITCODE
    }
}
$nodeExecutable = Join-Path $env:ProgramFiles 'nodejs\node.exe'
if (-not (Test-Path -LiteralPath $nodeExecutable)) { throw 'Node.js was not found.' }
$runnerArguments = @('"' + (Join-Path $PSScriptRoot 'auto-reply.cjs') + '"')
if (-not $Preview) { $runnerArguments += '--send' }
if ($ShowBrowser) { $runnerArguments += '--headful' }
if ($Platform -eq 'xiaohongshu') { $runnerArguments += '--xiaohongshu' }
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $nodeExecutable
$start.Arguments = $runnerArguments -join ' '
$start.WorkingDirectory = $PSScriptRoot
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$worker = New-Object System.Diagnostics.Process
$worker.StartInfo = $start
try {
    if (-not $worker.Start()) { throw 'The worker could not start.' }
    if (-not $worker.WaitForExit(420000)) {
        & "$env:SystemRoot\System32\taskkill.exe" /PID $worker.Id /T /F | Out-Null
        if (-not $worker.WaitForExit(10000)) { throw 'The timed-out worker could not be stopped.' }
        $statusFile = if ($Platform -eq 'xiaohongshu') { 'comments-output\xhs-reply-status.json' } else { 'comments-output\auto-reply-status.json' }
        $statusPath = Join-Path $PSScriptRoot $statusFile
        if (Test-Path -LiteralPath $statusPath) {
            $status = Get-Content -LiteralPath $statusPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($status.pid -eq $worker.Id) {
                $status.status = 'needs_attention'
                $status | Add-Member -NotePropertyName finished_at -NotePropertyValue ([DateTime]::UtcNow.ToString('o')) -Force
                $status.errors = @($status.errors) + 'Worker exceeded 7 minutes; its process tree was stopped for a scheduled retry.'
                $encoded = $status | ConvertTo-Json -Depth 20
                $encoded | Set-Content -LiteralPath ($statusPath + '.tmp') -Encoding UTF8
                Move-Item -LiteralPath ($statusPath + '.tmp') -Destination $statusPath -Force
                $runName = ([DateTimeOffset]$status.started_at).UtcDateTime.ToString('yyyy-MM-ddTHH-mm-ss-fffZ')
                $runFolder = if ($Platform -eq 'xiaohongshu') { 'xhs-runs' } else { 'auto-runs' }
                $resultPath = Join-Path $PSScriptRoot ('comments-output\' + $runFolder + '\' + $runName + '\result.json')
                if (Test-Path -LiteralPath (Split-Path -Parent $resultPath)) { $encoded | Set-Content -LiteralPath $resultPath -Encoding UTF8 }
            }
        }
        exit 1
    }
    exit $worker.ExitCode
} finally { $worker.Dispose() }
