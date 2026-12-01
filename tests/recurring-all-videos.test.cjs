const test=require('node:test'),assert=require('node:assert/strict');
const {mergeDiscovery,eligible,prioritizeLatest,continueAfterLocalFailure,retryPriority}=require('../.runtime/reply-all-videos-20261030.cjs');
const now=Date.parse('2026-11-02T10:00:00Z'),config={video_scope:'all',interval_minutes:10};
const videos=['1','2','3','4'].map(id=>({id,title:id}));
function progress(){return {pending:['1'],completed:['2'],deferred:{'3':['read failed']},blocked:['2:20','3:30'],submitted:[{comment_id:'10'}],last_checked:{'2':new Date(now-600000).toISOString(),'3':new Date(now-600000).toISOString()}};}
test('one known unsent comment failure does not defer the successful video backlog',()=>{
 const summary={started_at:new Date(now).toISOString(),errors:['mapping failed'],submitted:[{status:'submitted',acknowledged:true}]};
 const entry={status:'retryable',attempted_at:new Date(now+1).toISOString(),error:'mapping failed'};
 assert.equal(continueAfterLocalFailure(summary,{entries:{'1:10':entry}},'1'),true);
 for(const status of ['unconfirmed','attempting'])assert.equal(continueAfterLocalFailure(summary,{entries:{'1:10':{...entry,status}}},'1'),false);
 assert.equal(continueAfterLocalFailure({...summary,errors:['read timeout']},{entries:{'1:10':entry}},'1'),false);
 assert.equal(continueAfterLocalFailure({...summary,submitted:[]},{entries:{'1:10':entry}},'1'),false);
 assert.equal(continueAfterLocalFailure(summary,{entries:{'2:10':entry}},'1'),false);
 assert.equal(continueAfterLocalFailure(summary,{entries:{'1:10':{...entry,attempted_at:new Date(now-1).toISOString()}}},'1'),false);
});
test('failed priority video retries after two minutes without clearing comment exclusions',()=>{
 const p={...progress(),videos};const cfg={...config,priority_video_id:'3'};
 p.last_checked['3']=new Date(now-119999).toISOString();retryPriority(p,cfg,now);assert.deepEqual(p.pending,['1']);
 retryPriority(p,cfg,now+1);retryPriority(p,cfg,now+2);assert.deepEqual(p.pending,['1','3']);assert.deepEqual(p.blocked,['2:20','3:30']);
});
test('priority retry does not bypass auth or requeue completed or unknown videos',()=>{
 for(const reason of ['账号错误','登录失效','验证码','人工验证']){const p={...progress(),videos};p.deferred['3']=[reason];retryPriority(p,{...config,priority_video_id:'3'},now);assert.deepEqual(p.pending,['1']);}
 for(const id of ['2','unknown']){const p={...progress(),videos};retryPriority(p,{...config,priority_video_id:id},now);assert.deepEqual(p.pending,['1']);}
});
test('hot latest video alternates with the FIFO backlog without starving other works',()=>{
 const p={videos,pending:['2','3','1','4']},order=[];
 for(let i=0;i<6;i++){prioritizeLatest(p,config);const id=p.pending.shift();order.push(id);if(id==='1')p.pending.push(id);}
 assert.deepEqual(order,['1','2','1','3','1','4']);
});
test('priority does not requeue a finished or deferred latest video or alter one-time scope',()=>{
 const p={videos,pending:['2','3'],last_scheduled_video:'1'};
 prioritizeLatest(p,config);assert.deepEqual(p.pending,['2','3']);
 p.pending=['2','1','3'];prioritizeLatest(p,{});assert.deepEqual(p.pending,['2','1','3']);
});
test('persisted last scheduled video gives other works a turn after a hot batch timeout',()=>{
 const p={videos,pending:['2','1','3'],last_scheduled_video:'1'};
 prioritizeLatest(p,config);assert.equal(p.pending[0],'2');
});
test('explicit hot video stays prioritized after new uploads while other works advance',()=>{
 const p={videos:[{id:'new'},...videos],pending:['1','2','3','4']},order=[];
 for(let i=0;i<4;i++){prioritizeLatest(p,{...config,priority_video_id:'3'});const id=p.pending.shift();order.push(id);if(id==='3')p.pending.push(id);}
 assert.deepEqual(order,['3','3','1','3']);
});
test('explicit priority never inserts an absent or unowned video',()=>{
 for(const id of ['3','unknown']){const p={videos,pending:['2','1']};prioritizeLatest(p,{...config,priority_video_id:id});assert.deepEqual(p.pending,['2','1']);}
});
test('recurring discovery preserves the backlog, requeues due videos and discovers a new upload',()=>{
 const p=progress();mergeDiscovery(p,videos,config,now);
 assert.deepEqual(p.pending,['1','2','3','4']);assert.deepEqual(p.completed,[]);assert.deepEqual(p.deferred,{});
 assert.deepEqual(p.blocked,[]);assert.equal(p.submitted.length,1);assert.equal(p.status,'running');
 mergeDiscovery(p,videos,config,now+1);assert.deepEqual(p.pending,['1','2','3','4']);
});
test('completed and failed videos wait ten minutes before another scan',()=>{
 const p=progress();mergeDiscovery(p,videos,config,now-1);
 assert.deepEqual(p.pending,['1','4']);assert.deepEqual(p.completed,['2']);assert.ok(p.deferred['3']);
 mergeDiscovery(p,videos,config,now);assert.deepEqual(p.pending,['1','4','2','3']);
});
test('one-time discovery still keeps completed and deferred videos out of the queue',()=>{
 const p=progress();mergeDiscovery(p,videos,{},now);assert.deepEqual(p.pending,['1','4']);assert.deepEqual(p.blocked,['2:20','3:30']);
});
test('recurring scans still exclude acknowledged and ambiguous submissions',()=>{
 const comment={aweme_id:'2',cid:'20',user:{uid:'viewer'}};
 for(const status of ['submitted','already_replied','attempting','unconfirmed'])assert.equal(eligible(comment,{entries:{'2:20':{status}}},'owner',[]),false);
});
test('configured all-video scope reaches beyond the legacy six-video field without a CLI override',async()=>{
 const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'douyin-recurring-scope-'));
 try{
  for(const f of ['auto-reply.cjs','reply-policy.cjs','comment-images.cjs','creator-reply.cjs'])await fs.copyFile(path.join(__dirname,'..',f),path.join(root,f));
  await fs.writeFile(path.join(root,'auto-reply.config.json'),JSON.stringify({...config,enabled:true,owner:{uid:'123'},model:'gpt-6.1-terra',latest_video_count:6,secondary_interval_minutes:10}));
  require(path.join(root,'creator-reply.cjs')).readCreatorWorks=async()=>Array.from({length:17},(_,i)=>({item_id_plain:String(i+1),anchor_user_id:'123',create_time:'发布于2026年11月01日 12:00',media_type:4,title:'video'+i}));
  const worker=require(path.join(root,'auto-reply.cjs')),checked=[];
  Object.assign(worker.BrowserSession.prototype,{open:async()=>{},close:async()=>{},comments:async v=>{checked.push(v.id);return [];}});
  const result=await worker.run({send:false});assert.equal(result.latest_videos.length,17);assert.equal(checked.length,17);assert.equal(result.check_scope,'all_published_videos');assert.deepEqual(result.errors,[]);
 }finally{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('douyin-recurring-scope-'));await fs.rm(root,{recursive:true,force:true});}
});

test('the scheduled launcher routes all-video work to the controller and respects a pause',async()=>{
 const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
 const execFile=require('node:util').promisify(require('node:child_process').execFile);
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'douyin-all-launcher-'));
 try{
  await fs.mkdir(path.join(root,'.runtime'));
  await fs.copyFile(path.join(__dirname,'../Run-AutoReply.ps1'),path.join(root,'Run-AutoReply.ps1'));
  await fs.writeFile(path.join(root,'.runtime/Run-LatestFourCatchup-20261025.ps1'),"Write-Output 'ALL_CONTROLLER_CALLED'\nexit 0\n");
  const run=()=>execFile(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-File',path.join(root,'Run-AutoReply.ps1')],{windowsHide:true,timeout:20000});
  await fs.writeFile(path.join(root,'auto-reply.config.json'),JSON.stringify({...config,enabled:true}));
  assert.match((await run()).stdout,/ALL_CONTROLLER_CALLED/);
  await fs.writeFile(path.join(root,'auto-reply.config.json'),JSON.stringify({...config,enabled:false}));
  assert.equal((await run()).stdout.trim(),'');
 }finally{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('douyin-all-launcher-'));await fs.rm(root,{recursive:true,force:true});}
});
