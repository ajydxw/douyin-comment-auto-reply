param([switch]$Notify)
$ErrorActionPreference = 'Stop'
$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
$report = & $node (Join-Path $PSScriptRoot 'image-usage-report.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Douyin usage report failed' }
Write-Output $report
if ($Notify) {
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    $icon = New-Object System.Windows.Forms.NotifyIcon
    try {
        $icon.Icon = [System.Drawing.SystemIcons]::Information
        $icon.Visible = $true
        $icon.BalloonTipTitle = 'Douyin / Token Report'
        $icon.BalloonTipText = [string]$report
        $icon.ShowBalloonTip(10000)
        Start-Sleep -Seconds 11
    } finally { $icon.Dispose() }
}
