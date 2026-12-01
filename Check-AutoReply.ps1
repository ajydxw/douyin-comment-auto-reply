param([ValidateSet('douyin','xiaohongshu')][string]$Platform = 'douyin')
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$taskName = if ($Platform -eq 'xiaohongshu') { 'Xiaohongshu-Codex-Reply-Latest4' } else { 'Douyin-Codex-Reply-Latest4' }
$prefix = if ($Platform -eq 'xiaohongshu') { 'xhs-reply' } else { 'auto-reply' }
$runFolder = if ($Platform -eq 'xiaohongshu') { 'xhs-runs' } else { 'auto-runs' }
$task = Get-ScheduledTask -TaskName $taskName
$timeTrigger = $task.Triggers | Where-Object { $_.Repetition.Interval } | Select-Object -First 1
$logonTrigger = $task.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' } | Select-Object -First 1
$taskInfo = Get-ScheduledTaskInfo -TaskName $task.TaskName
$state = Get-Content -LiteralPath ('browser_data\' + $prefix + '-state.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$status = Get-Content -LiteralPath ('comments-output\' + $prefix + '-status.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$recentRuns = @(Get-ChildItem -LiteralPath ('comments-output\' + $runFolder) -Directory |
    Where-Object { $_.LastWriteTimeUtc -ge (Get-Date).ToUniversalTime().AddHours(-12) } |
    ForEach-Object {
        $resultFile = Join-Path $_.FullName 'result.json'
        if (Test-Path -LiteralPath $resultFile) { Get-Content -LiteralPath $resultFile -Raw -Encoding UTF8 | ConvertFrom-Json }
    })
$completed = @('complete','no_new_comments','waiting_for_text')
$lastSuccess = $recentRuns | Where-Object { $_.mode -eq 'send' -and $_.status -in $completed } |
    Sort-Object finished_at -Descending | Select-Object -First 1
$now = [DateTimeOffset]::UtcNow
$runAge = if ($status.started_at) { ($now - [DateTimeOffset]$status.started_at).TotalMinutes } else { [double]::PositiveInfinity }
$successAge = if ($lastSuccess) { ($now - [DateTimeOffset]$lastSuccess.finished_at).TotalMinutes } else { [double]::PositiveInfinity }
$stalled = $status.status -eq 'running' -and $runAge -gt 8
$uncertain = @($state.entries.PSObject.Properties.Value | Where-Object { $_.status -in @('attempting','unconfirmed') }).Count
$healthy = $task.Settings.Enabled -and -not $state.paused -and -not $stalled -and $uncertain -eq 0 -and $successAge -le 20 -and ($status.status -eq 'running' -or $status.status -in $completed)
$result = [ordered]@{
    checked_at = (Get-Date).ToString('o')
    health = if ($stalled) { 'stalled' } elseif ($healthy) { 'healthy' } else { 'needs_attention' }
    task_enabled = $task.Settings.Enabled
    task_state = [string]$task.State
    task_interval = $timeTrigger.Repetition.Interval
    logon_trigger_enabled = [bool]$logonTrigger.Enabled
    logon_trigger_user = $logonTrigger.UserId
    retry_interval = $task.Settings.RestartInterval
    retry_limit = $task.Settings.RestartCount
    next_run = $taskInfo.NextRunTime.ToString('o')
    paused = [bool]$state.paused
    last_worker_status = $status.status
    current_stage = $status.stage
    last_errors = @($status.errors)
    last_success_at = $lastSuccess.finished_at
    unconfirmed_comments = $uncertain
    recent_completed_runs = @($recentRuns | Where-Object { $_.status -in $completed }).Count
    recent_failed_runs = @($recentRuns | Where-Object { $_.status -in @('needs_attention','paused') }).Count
    calls_model_for_this_check = $false
}
$result | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath ('comments-output\' + $prefix + '-health.json') -Encoding UTF8
$result | ConvertTo-Json -Depth 4
