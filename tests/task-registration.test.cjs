const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {promisify}=require('node:util');
const execFile=promisify(require('node:child_process').execFile);
const powershell=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
const scriptHost=path.join(process.env.SystemRoot,'System32','wscript.exe');

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'douyin task registration '));
  t.after(async()=>{
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('douyin task registration '));
    await fs.rm(root,{recursive:true,force:true});
  });
  await fs.copyFile(path.resolve(__dirname,'../Install-AutoReplyTask.ps1'),path.join(root,'Install-AutoReplyTask.ps1'));
  await fs.copyFile(path.resolve(__dirname,'../Run-Background.vbs'),path.join(root,'Run-Background.vbs'));
  await fs.writeFile(path.join(root,'Run-AutoReply.ps1'),'');
  await fs.writeFile(path.join(root,'auto-reply.config.json'),JSON.stringify({enabled:true,interval_minutes:5,secondary_interval_minutes:30}));
  await fs.writeFile(path.join(root,'register-fixture.ps1'),String.raw`
param([switch]$Existing,[switch]$ExistingEnabled,[switch]$Disabled,[string]$Platform='douyin')
$global:registration = $null
function Get-ScheduledTask {
  param($TaskName)
  if ($Existing) {
    $scriptFile = Join-Path $PSScriptRoot 'Run-AutoReply.ps1'
    return [pscustomobject]@{TaskName=$TaskName;Actions=@([pscustomobject]@{Arguments="-File $scriptFile"});Settings=[pscustomobject]@{Enabled=[bool]$ExistingEnabled}}
  }
}
function New-ScheduledTaskAction { param($Execute,$Argument,$WorkingDirectory); [pscustomobject]@{Execute=$Execute;Argument=$Argument;WorkingDirectory=$WorkingDirectory} }
function New-ScheduledTaskTrigger {
  param([switch]$Once,[datetime]$At,[timespan]$RepetitionInterval,[switch]$AtLogOn,[string]$User)
  if ($AtLogOn) { return [pscustomobject]@{Kind='Logon';User=$User} }
  [pscustomobject]@{Kind='Time';Start=$At.ToString('o');RepetitionInterval=$RepetitionInterval.ToString()}
}
function New-ScheduledTaskPrincipal { param($UserId,$LogonType,$RunLevel); [pscustomobject]@{UserId=$UserId;LogonType=$LogonType;RunLevel=$RunLevel} }
function New-ScheduledTaskSettingsSet {
  param($MultipleInstances,[switch]$StartWhenAvailable,[switch]$RunOnlyIfNetworkAvailable,[switch]$AllowStartIfOnBatteries,[switch]$DontStopIfGoingOnBatteries,[timespan]$ExecutionTimeLimit,[int]$RestartCount,[timespan]$RestartInterval)
  [pscustomobject]@{MultipleInstances=$MultipleInstances;StartWhenAvailable=[bool]$StartWhenAvailable;RunOnlyIfNetworkAvailable=[bool]$RunOnlyIfNetworkAvailable;AllowStartIfOnBatteries=[bool]$AllowStartIfOnBatteries;DontStopIfGoingOnBatteries=[bool]$DontStopIfGoingOnBatteries;ExecutionTimeLimit=$ExecutionTimeLimit.ToString();RestartCount=$RestartCount;RestartInterval=$RestartInterval.ToString();Enabled=$true}
}
function Register-ScheduledTask {
  param($TaskName,$Action,$Trigger,$Principal,$Settings,$Description,[switch]$Force)
  $global:registration=[ordered]@{TaskName=$TaskName;Action=$Action;Triggers=@($Trigger);Principal=$Principal;Settings=$Settings;Description=$Description;Force=[bool]$Force}
}
function Get-ScheduledTaskInfo { param($TaskName); [pscustomobject]@{TaskName=$TaskName;NextRunTime=$null;LastTaskResult=0} }
if ($Disabled) { & (Join-Path $PSScriptRoot 'Install-AutoReplyTask.ps1') -Disabled -Platform $Platform }
else { & (Join-Path $PSScriptRoot 'Install-AutoReplyTask.ps1') -Platform $Platform }
$global:registration | ConvertTo-Json -Depth 6 -Compress
`);
  return root;
}

async function register(root,args=[]){
  let result;
  try{result=await execFile(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'register-fixture.ps1'),...args],{cwd:root,windowsHide:true,timeout:20000});}
  catch(error){error.message+=`\n${error.stdout||''}\n${error.stderr||''}`;throw error;}
  const lines=result.stdout.trim().split(/\r?\n/);
  return JSON.parse(lines.at(-1));
}

test('XHS registers its own ten-minute task with logon recovery and the XHS worker argument',async t=>{
  const root=await fixture(t);
  await fs.writeFile(path.join(root,'xhs-reply.config.json'),JSON.stringify({enabled:true,interval_minutes:10,secondary_interval_minutes:10}));
  const task=await register(root,['-Platform','xiaohongshu']);
  assert.equal(task.TaskName,'Xiaohongshu-Codex-Reply-Latest4');
  assert.match(task.Action.Argument,/-Platform xiaohongshu$/);
  assert.equal(task.Triggers[1].RepetitionInterval,'00:10:00');
  assert.equal(task.Triggers[0].Kind,'Logon');assert.equal(task.Settings.Enabled,true);
});

test('registration resumes at user logon, catches missed runs, and preserves a disabled task',async t=>{
  const root=await fixture(t);const task=await register(root,['-Existing']);
  assert.equal(task.Settings.Enabled,false);
  assert.deepEqual(task.Triggers.map(trigger=>trigger.Kind),['Logon','Time']);
  assert.equal(task.Triggers[0].User,task.Principal.UserId);
  assert.equal(task.Principal.LogonType,'Interactive');
  assert.equal(task.Triggers[1].RepetitionInterval,'00:05:00');
  assert.equal(task.Settings.StartWhenAvailable,true);
  assert.equal(task.Settings.RunOnlyIfNetworkAvailable,true);
  assert.equal(task.Settings.AllowStartIfOnBatteries,true);
  assert.equal(task.Settings.DontStopIfGoingOnBatteries,true);
  assert.equal(task.Settings.MultipleInstances,'IgnoreNew');
  assert.equal(task.Settings.RestartInterval,'00:01:00');
  assert.equal(task.Settings.RestartCount,2);
});

test('registration preserves enabled state and explicit Disabled always wins',async t=>{
  const root=await fixture(t);
  assert.equal((await register(root,['-Existing','-ExistingEnabled'])).Settings.Enabled,true);
  assert.equal((await register(root,['-Existing','-ExistingEnabled','-Disabled'])).Settings.Enabled,false);
});

test('a new registration is enabled unless explicitly requested disabled',async t=>{
  const root=await fixture(t);
  const task=await register(root);
  assert.equal(task.Settings.Enabled,true);
  assert.equal(task.Action.Execute,scriptHost);
  assert.equal(task.Action.Argument,`//B //NoLogo "${path.join(root,'Run-Background.vbs')}" "${path.join(root,'Run-AutoReply.ps1')}"`);
  assert.equal((await register(root,['-Disabled'])).Settings.Enabled,false);
});

test('the background launcher hides the console, passes script arguments and returns the child exit code',async t=>{
  const root=await fixture(t);
  const script=path.join(root,'window probe.ps1');
  const result=path.join(root,'probe.json');
  await fs.writeFile(script,String.raw`
param([string]$Result, [switch]$Check)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ConsoleProbe {
    [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr handle);
}
'@
[pscustomobject]@{
    Visible = [ConsoleProbe]::IsWindowVisible([ConsoleProbe]::GetConsoleWindow())
    Check = [bool]$Check
} | ConvertTo-Json -Compress | Set-Content -LiteralPath $Result -Encoding ASCII
exit 37
`);
  const launcher=path.join(root,'Run-Background.vbs');
  await assert.rejects(execFile(scriptHost,['//B','//NoLogo',launcher,script,'-Result',result,'-Check'],
    {cwd:root,windowsHide:true,timeout:12000}),{code:37});
  assert.deepEqual(JSON.parse(await fs.readFile(result,'utf8')),{Visible:false,Check:true});
});

test('all-video mode registers a ten-minute trigger and allows the bounded controller to drain its queue',async t=>{
  const root=await fixture(t);
  await fs.writeFile(path.join(root,'auto-reply.config.json'),JSON.stringify({enabled:true,video_scope:'all',interval_minutes:10,secondary_interval_minutes:10}));
  const task=await register(root);
  assert.equal(task.Triggers[1].RepetitionInterval,'00:10:00');
  assert.equal(task.Settings.ExecutionTimeLimit,'01:30:00');
  assert.equal(task.Settings.MultipleInstances,'IgnoreNew');
  assert.equal(task.Triggers[0].Kind,'Logon');
  assert.match(task.Description,/all owned Douyin videos every 10 minutes/);
});
