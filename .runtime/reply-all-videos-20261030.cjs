const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {createBatchProcess}=require('./reusable-batch-process.cjs');
const worker=require('../auto-reply.cjs'),{nativeComments,nativeReplies}=require('./reply-latest-four-20261025.cjs');
const root=path.resolve(__dirname,'..'),file=path.join(__dirname,'all-videos-progress-20261030.json');
const lock=path.join(__dirname,'latest-four-controller-20261025.lock');
const read=async f=>JSON.parse((await fs.readFile(f,'utf8')).replace(/^\uFEFF/,''));
const write=async(f,v)=>{await fs.writeFile(f+'.tmp',JSON.stringify(v,null,2));await fs.rename(f+'.tmp',f);};
function eligible(comment,state,owner,blocked){
 const id=worker.keyFor(comment.aweme_id,comment.cid);
 return String(comment.user?.uid)!==owner&&!blocked.includes(id)&&!worker.blocksNewReply(state.entries[id]?.status);
}

function mergeDiscovery(progress,videos,config,now=Date.now()){
 const recurring=config.video_scope==='all',interval=Number(config.interval_minutes)*60000;
 if(recurring)assert.ok(Number.isFinite(interval)&&interval>0,'Invalid recurring interval');
 const priorityCount=Number(config.priority_video_count)>0?Number(config.priority_video_count):0;
 const oldInterval=Number(config.old_video_interval_minutes)>0?Number(config.old_video_interval_minutes)*60000:interval;
 const seen=new Set([...(progress.pending||[]),...(recurring?[]:progress.completed||[]),...(recurring?[]:Object.keys(progress.deferred||{}))]);
 const queued=new Set(),freshPriority=[];progress.pending||=[];
 for(let i=0;i<videos.length;i++){
  const video=videos[i];
  const checked=Date.parse(progress.last_checked?.[video.id]);
  const dueInterval=priorityCount>0&&i>=priorityCount?oldInterval:interval;
  if(!seen.has(video.id)&&(!recurring||!Number.isFinite(checked)||now-checked>=dueInterval)){
   if(priorityCount>0&&i<priorityCount)freshPriority.push(video.id);
   else progress.pending.push(video.id);
   seen.add(video.id);queued.add(video.id);
  }
 }
 if(freshPriority.length)progress.pending.unshift(...freshPriority);
 if(recurring){
  progress.completed=progress.completed.filter(id=>!queued.has(id));
  for(const id of queued)delete progress.deferred[id];
  // Only reset per-pass read failures; the persistent attempted/submitted ledger stays authoritative.
  progress.blocked=progress.blocked.filter(id=>!queued.has(id.split(':')[0]));
 }
 progress.videos=videos.map(v=>({id:v.id,title:v.title}));
 progress.last_discovery_at=new Date(now).toISOString();
 if(progress.pending.length)progress.status='running';
}

function continueAfterLocalFailure(summary,state,target){
 if(!summary.errors.length||!summary.submitted.some(v=>v.status==='submitted'&&v.acknowledged===true))return false;
 const failures=Object.entries(state.entries).filter(([id,v])=>id.startsWith(target+':')&&v.status==='retryable'&&Date.parse(v.attempted_at)>=Date.parse(summary.started_at)).map(([,v])=>v.error);
 return summary.errors.every(error=>failures.includes(error));
}

function retryPriority(progress,config,now=Date.now()){
 const id=config.priority_video_id;
 if(config.video_scope!=='all'||!id||progress.pending.includes(id)||!progress.videos?.some(v=>v.id===id)||!progress.deferred[id])return;
 if(progress.deferred[id].some(error=>/登录|账号|验证码|人工验证/u.test(error)))return;
 const checked=Date.parse(progress.last_checked?.[id]);
 if(!Number.isFinite(checked)||now-checked<120000)return;
 // Retry the video with fresh ownership checks; retain blocked and ambiguous comment records.
 progress.pending.push(id);progress.status='running';
}

function prioritizeLatest(progress,config){
 if(config.video_scope!=='all')return;
 const latest=config.priority_video_id
  ? progress.videos?.find(video=>video.id===config.priority_video_id)?.id
  : progress.videos?.[0]?.id;
 const index=progress.pending.indexOf(latest);
 const streak=progress.last_scheduled_video===latest?(progress.priority_streak||1):0;
 // Give an explicitly selected hot video two batches, then advance the FIFO backlog.
 if(index>0&&streak<(config.priority_video_id?2:1)){
  progress.pending.splice(index,1);progress.pending.unshift(latest);
 }
 progress.priority_streak=progress.pending[0]===latest?Math.min(streak+1,2):0;
 progress.last_scheduled_video=progress.pending[0];
}

async function child(mode,reusedSession){
 const config=await read(path.join(root,'auto-reply.config.json'));if(!config.enabled)return;assert.match(String(config.owner?.uid||''),/^\d+$/u);
 const progress=await read(file),target=progress.pending?.[0];assert.equal(progress.owner_uid,config.owner.uid);let limited=false;
 const discoverOnly=mode==='--discover';
 if(!discoverOnly&&!target)return;
 const session=reusedSession||new worker.BrowserSession(config);
 session.comments=async function(video,needed=[]){
  const filter=c=>eligible(c,this.allState,config.owner.uid,progress.blocked);
  const rows=await nativeComments(this,video,Infinity,needed,needed.length?undefined:items=>{
   if(items.filter(c=>filter(c)&&worker.ordinaryBatchSlot(video,c,this.allState,config)).length>=config.max_replies_per_run){limited=true;return true;}return false;
  });
  return rows.filter(c=>needed.length?needed.includes(String(c.cid)):filter(c));
 };
 // nativeReplies takes a session argument; retain its native ownership checks.
 session.replies=async function(c){return nativeReplies(this,c);};
 const summary=await worker.run({send:!discoverOnly,discoverOnly,queuedOnly:true,allVideos:true,
  session,keepSession:Boolean(reusedSession),videoId:discoverOnly?undefined:target,blockedIds:progress.blocked});
 if(summary.status==='already_running')return 3;
 if(summary.status==='disabled')return;
 if(summary.status==='paused'||summary.errors.some(e=>/登录|账号|验证码|人工验证/u.test(e))){
  progress.last_error=summary.errors;await write(file,progress);throw Error('登录或验证要求，停止全部作品回复。');
 }
 if(discoverOnly){
  assert.ok(summary.latest_videos.length&&!summary.errors.length,JSON.stringify(summary.errors));
  mergeDiscovery(progress,summary.latest_videos,config);
  progress.work_list_coverage=summary.work_list_coverage;
 }else{
  assert.equal(progress.pending.shift(),target);
  for(const skipped of summary.skipped)if(['existing_thread_not_fully_read','comment_changed_or_missing'].includes(skipped.reason)){
   const id=`${skipped.video_id}:${skipped.comment_id}`;if(!progress.blocked.includes(id))progress.blocked.push(id);
  }
  let localFailure=false;
  if(summary.errors.length){
   const state=session.allState, started=Date.parse(summary.started_at);
   for(const [id,v] of Object.entries(state.entries)){
    if(id.startsWith(target+':')&&['retryable','attempting','unconfirmed'].includes(v.status)
     &&Date.parse(v.attempted_at)>=started&&!progress.blocked.includes(id))progress.blocked.push(id);
   }
   localFailure=continueAfterLocalFailure(summary,state,target);
  }
  progress.rounds.push({video_id:target,started_at:summary.started_at,submitted:summary.submitted.length,errors:summary.errors});
  progress.submitted.push(...summary.submitted);
  if(summary.errors.length&&!localFailure)progress.deferred[target]=summary.errors;
  else if(limited||localFailure){progress.pending.push(target);delete progress.deferred[target];}
  else progress.completed.push(target);
  if(!localFailure&&(!limited||summary.errors.length))(progress.last_checked||={})[target]=summary.finished_at;
 }
 progress.updated_at=new Date().toISOString();
 if(mode==='--batch'&&!progress.pending.length)progress.status=Object.keys(progress.deferred).length||progress.blocked.length?'complete_with_blocks':'complete';
 await write(file,progress);
 console.log(JSON.stringify({phase:mode,status:summary.status,video_id:target,videos:progress.videos?.length,pending:progress.pending.length,submitted:summary.submitted.length,total_submitted:progress.submitted.length,work_list_coverage:progress.work_list_coverage,errors:summary.errors}));
}

async function serve(){
 const session=new worker.BrowserSession(await read(path.join(root,'auto-reply.config.json')));
 let busy=false;
 const close=async()=>{await worker.releaseSession(session).catch(()=>{});process.exit(0);};
 process.on('disconnect',close);
 process.on('message',async({mode})=>{
  if(mode==='close')return close();
  if(busy)return;
  busy=true;
  let result;
  try{assert.ok(['--discover','--batch'].includes(mode));result={code:(await child(mode,session))||0};}
  catch(error){await worker.releaseSession(session).catch(()=>{});result={error:error.stack};}
  finally{busy=false;}
  if(process.connected)process.send(result);
 });
}
module.exports={eligible,mergeDiscovery,prioritizeLatest,continueAfterLocalFailure,retryPriority,child};
if(require.main===module)(async()=>{
 if(process.argv[2]==='--serve')return serve();
 if(['--discover','--batch'].includes(process.argv[2])){process.exitCode=(await child(process.argv[2]))||0;return;}
 if(!await worker.takeLock(lock)){console.log('Catch-up controller already running.');return;}
 const host=createBatchProcess(__filename),bounded=mode=>host.run(mode);
 try{
  while(await bounded('--discover')===3)await new Promise(r=>setTimeout(r,5000));
  for(;;){
   const config=await read(path.join(root,'auto-reply.config.json'));if(!config.enabled)break;
   const progress=await read(file);
   if(config.video_scope==='all'&&Date.now()-Date.parse(progress.last_discovery_at||0)>=Number(config.interval_minutes)*60000){
    if(await bounded('--discover')===3)await new Promise(r=>setTimeout(r,5000));
    continue;
   }
   retryPriority(progress,config);
   if(!progress.pending.length)break;
   prioritizeLatest(progress,config);await write(file,progress);
   const target=progress.pending[0];
   try{if(await bounded('--batch')===3)await new Promise(r=>setTimeout(r,5000));}
   catch(error){if(error.code!=='BATCH_TIMEOUT')throw error;const p=await read(file);if(p.pending[0]===target){p.pending.shift();p.deferred[target]=[error.message];(p.last_checked||={})[target]=new Date().toISOString();await write(file,p);}}
  }
  const p=await read(file);if(p.status==='running'&&!p.pending.length){p.status=Object.keys(p.deferred).length||p.blocked.length?'complete_with_blocks':'complete';await write(file,p);}
 }finally{await host.close();await fs.unlink(lock).catch(()=>{});}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
