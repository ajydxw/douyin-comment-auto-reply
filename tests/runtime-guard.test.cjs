const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {promisify}=require('node:util');
const execFile=promisify(require('node:child_process').execFile);
const powershell=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'douyin runtime test '));
  await fs.writeFile(path.join(root,'auto-reply.config.json'),JSON.stringify({enabled:true}));
  t.after(async()=>{
    const pids=JSON.parse(await fs.readFile(path.join(root,'pids.json'),'utf8').catch(()=>'[]'));
    for(const pid of pids){try{process.kill(pid,0);await execFile('taskkill.exe',['/PID',String(pid),'/T','/F'],{windowsHide:true});}catch{}}
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('douyin runtime test '));
    await fs.rm(root,{recursive:true,force:true});
  });
  return root;
}

const run=(root,file)=>execFile(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,file)],
  {cwd:root,windowsHide:true,timeout:20000});

test('XHS Windows runner selects the XHS worker and preserves preview mode',async t=>{
  const root=await fixture(t);
  await fs.copyFile(path.resolve(__dirname,'../Run-AutoReply.ps1'),path.join(root,'Run-AutoReply.ps1'));
  await fs.writeFile(path.join(root,'auto-reply.cjs'),"require('node:fs').writeFileSync('args.json',JSON.stringify(process.argv.slice(2)));");
  await execFile(powershell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'Run-AutoReply.ps1'),'-Platform','xiaohongshu','-Preview'],{cwd:root,windowsHide:true,timeout:20000});
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'args.json'),'utf8')),['--xiaohongshu']);
});

test('Windows runner preserves a worker failure code with spaces in its path',async t=>{
  const root=await fixture(t);
  await fs.copyFile(path.resolve(__dirname,'../Run-AutoReply.ps1'),path.join(root,'Run-AutoReply.ps1'));
  await fs.writeFile(path.join(root,'auto-reply.cjs'),"require('node:fs').writeFileSync('args.json',JSON.stringify(process.argv.slice(2)));process.exit(7);");
  await assert.rejects(run(root,'Run-AutoReply.ps1'),error=>error.code===7);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(root,'args.json'),'utf8')),['--send']);
});

test('a hung worker is stopped with its children and recorded as failed',async t=>{
  const root=await fixture(t);
  const runner=await fs.readFile(path.resolve(__dirname,'../Run-AutoReply.ps1'),'utf8');
  assert.ok(runner.includes('WaitForExit(420000)'));
  await fs.writeFile(path.join(root,'Run-AutoReply.ps1'),runner.replace('WaitForExit(420000)','WaitForExit(1500)'));
  await fs.writeFile(path.join(root,'auto-reply.cjs'),`
    const fs=require('node:fs');const {spawn}=require('node:child_process');
    const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});
    fs.writeFileSync('pids.json',JSON.stringify([process.pid,child.pid]));
    const started=new Date().toISOString(),directory='comments-output/auto-runs/'+started.replace(/[:.]/g,'-');
    fs.mkdirSync(directory,{recursive:true});
    fs.writeFileSync('comments-output/auto-reply-status.json',JSON.stringify({pid:process.pid,started_at:started,status:'running',errors:[]}));
    setInterval(()=>{},1000);
  `);
  await assert.rejects(run(root,'Run-AutoReply.ps1'),error=>error.code===1);
  const pids=JSON.parse(await fs.readFile(path.join(root,'pids.json'),'utf8'));
  for(const pid of pids)assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
  const status=JSON.parse((await fs.readFile(path.join(root,'comments-output/auto-reply-status.json'),'utf8')).replace(/^\uFEFF/,''));
  assert.equal(status.status,'needs_attention');assert.match(status.errors[0],/7 minutes/);
  assert.ok(status.finished_at);
  const result=JSON.parse((await fs.readFile(path.join(root,'comments-output/auto-runs',status.started_at.replace(/[:.]/g,'-'),'result.json'),'utf8')).replace(/^\uFEFF/,''));
  assert.equal(result.status,'needs_attention');
});

test('health reports a stale worker despite a successful scheduled-task exit code',async t=>{
  const root=await fixture(t);
  await fs.copyFile(path.resolve(__dirname,'../Check-AutoReply.ps1'),path.join(root,'Check-AutoReply.ps1'));
  await fs.mkdir(path.join(root,'browser_data'));
  await fs.mkdir(path.join(root,'comments-output/auto-runs/old'),{recursive:true});
  const old=new Date(Date.now()-7*3600000).toISOString();
  await fs.writeFile(path.join(root,'browser_data/auto-reply-state.json'),JSON.stringify({entries:{'777:1':{status:'attempting'}}}));
  await fs.writeFile(path.join(root,'comments-output/auto-reply-status.json'),JSON.stringify({status:'running',stage:'read_profile',started_at:old,errors:[]}));
  await fs.writeFile(path.join(root,'comments-output/auto-runs/old/result.json'),JSON.stringify({mode:'send',status:'no_new_comments',finished_at:old}));
  await fs.writeFile(path.join(root,'check-fixture.ps1'),`
    function Get-ScheduledTask { [pscustomobject]@{TaskName='fixture';Settings=@{Enabled=$true;RestartInterval='PT1M';RestartCount=2};State='Ready';Triggers=@(@{CimClass=@{CimClassName='MSFT_TaskLogonTrigger'};Enabled=$true;UserId='fixture-user'},@{CimClass=@{CimClassName='MSFT_TaskTimeTrigger'};Repetition=@{Interval='PT5M'}})} }
    function Get-ScheduledTaskInfo { [pscustomobject]@{NextRunTime=(Get-Date).AddMinutes(10);LastTaskResult=0} }
    & (Join-Path $PSScriptRoot 'Check-AutoReply.ps1')
  `);
  const {stdout}=await run(root,'check-fixture.ps1');const health=JSON.parse(stdout.replace(/^\uFEFF/,''));
  assert.equal(health.health,'stalled');assert.equal(health.unconfirmed_comments,1);assert.equal(health.calls_model_for_this_check,false);
  assert.equal(health.task_interval,'PT5M');assert.equal(health.logon_trigger_enabled,true);assert.equal(health.logon_trigger_user,'fixture-user');
  const now=new Date().toISOString();
  await fs.writeFile(path.join(root,'comments-output/auto-reply-status.json'),JSON.stringify({status:'no_new_comments',started_at:now,errors:[]}));
  await fs.writeFile(path.join(root,'comments-output/auto-runs/old/result.json'),JSON.stringify({mode:'send',status:'no_new_comments',finished_at:now}));
  const next=JSON.parse((await run(root,'check-fixture.ps1')).stdout.replace(/^\uFEFF/,''));
  assert.equal(next.health,'needs_attention');assert.equal(next.unconfirmed_comments,1);
});
