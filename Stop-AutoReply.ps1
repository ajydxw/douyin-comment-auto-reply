param([ValidateSet('douyin','xiaohongshu')][string]$Platform = 'douyin')
$ErrorActionPreference = 'Stop'
$prefix = if ($Platform -eq 'xiaohongshu') { 'xhs-reply' } else { 'auto-reply' }
$taskName = if ($Platform -eq 'xiaohongshu') { 'Xiaohongshu-Codex-Reply-Latest4' } else { 'Douyin-Codex-Reply-Latest4' }
$configFile = Join-Path $PSScriptRoot ($prefix + '.config.json')
$configuration = Get-Content -LiteralPath $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
$configuration.enabled = $false
$configuration | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $configFile -Encoding UTF8
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($task) {
    Disable-ScheduledTask -TaskName $task.TaskName | Out-Null
    Stop-ScheduledTask -TaskName $task.TaskName -ErrorAction SilentlyContinue
}
$statusFile = Join-Path $PSScriptRoot ('comments-output\' + $prefix + '-status.json')
@{status='disabled';finished_at=(Get-Date).ToUniversalTime().ToString('o')} | ConvertTo-Json | Set-Content -LiteralPath $statusFile -Encoding UTF8
Write-Output 'Automatic replies are stopped.'
