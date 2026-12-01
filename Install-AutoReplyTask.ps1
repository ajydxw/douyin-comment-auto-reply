param([switch]$Disabled, [ValidateSet('douyin','xiaohongshu')][string]$Platform = 'douyin')
$ErrorActionPreference = 'Stop'
$taskName = if ($Platform -eq 'xiaohongshu') { 'Xiaohongshu-Codex-Reply-Latest4' } else { 'Douyin-Codex-Reply-Latest4' }
$scriptFile = Join-Path $PSScriptRoot 'Run-AutoReply.ps1'
$configName = if ($Platform -eq 'xiaohongshu') { 'xhs-reply.config.json' } else { 'auto-reply.config.json' }
$configFile = Join-Path $PSScriptRoot $configName
$configuration = Get-Content -LiteralPath $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $configuration.enabled -and -not $Disabled) { throw 'Enable the tested auto-reply configuration before scheduling.' }
$existingTask = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existingTask -and ($existingTask.Actions.Arguments -notlike ('*' + $scriptFile + '*'))) {
    throw 'A scheduled task with this name belongs to a different script.'
}
$scriptHost = Join-Path $env:SystemRoot 'System32\wscript.exe'
$launcher = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'Run-Background.vbs')).Path
$userId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$arguments = '//B //NoLogo "' + $launcher + '" "' + $scriptFile + '"'
if ($Platform -eq 'xiaohongshu') { $arguments += ' -Platform xiaohongshu' }
$action = New-ScheduledTaskAction -Execute $scriptHost -Argument $arguments -WorkingDirectory $PSScriptRoot
$triggers = @(
    (New-ScheduledTaskTrigger -AtLogOn -User $userId)
    (New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes($configuration.interval_minutes) -RepetitionInterval (New-TimeSpan -Minutes $configuration.interval_minutes))
)
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$allVideos = $Platform -eq 'douyin' -and $configuration.video_scope -eq 'all'
$taskMinutes = if ($allVideos) { 90 } else { 9 }
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -RunOnlyIfNetworkAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes $taskMinutes) -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 1)
$taskEnabled = -not $Disabled
if ($existingTask -and -not $Disabled) { $taskEnabled = [bool]$existingTask.Settings.Enabled }
$settings.Enabled = $taskEnabled
$description = "Reply to the newest $Platform video every $($configuration.interval_minutes) minutes and the other three newest videos every $($configuration.secondary_interval_minutes) minutes, using the existing Codex ChatGPT login."
if ($allVideos) { $description = "Check all owned Douyin videos every $($configuration.interval_minutes) minutes; resume the deduplicated queue and reply to new comments using Codex ChatGPT login." }
Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Description $description -Force | Out-Null
Get-ScheduledTaskInfo -TaskName $taskName | Select-Object TaskName, NextRunTime, LastTaskResult | ConvertTo-Json -Compress
