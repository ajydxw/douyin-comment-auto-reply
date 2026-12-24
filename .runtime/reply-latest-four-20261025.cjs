const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const worker=require('../auto-reply.cjs');
const publicComments=worker.BrowserSession.prototype.comments,publicReplies=worker.BrowserSession.prototype.replies;
const {sendCreatorReply}=require('../creator-reply.cjs');
const newOnly=process.argv.includes('--new-comments');
const root=path.resolve(__dirname,'..'),baselineFile=path.join(__dirname,'latest-four-progress-20261025.json');
const progressFile=newOnly?path.join(__dirname,'new-comments-progress-20261026.json'):baselineFile;
const stateFile=path.join(root,'browser_data/auto-reply-state.json');
const controllerLock=path.join(__dirname,'latest-four-controller-20261025.lock');
const onceScopeFile=path.join(__dirname,'concentrated-once-scope.json');
const read=async file=>JSON.parse((await fs.readFile(file,'utf8')).replace(/^\uFEFF/,''));
const write=async(file,value)=>{await fs.writeFile(file+'.tmp',JSON.stringify(value,null,2));await fs.rename(file+'.tmp',file);};
const key=item=>`${item.video_id}:${item.comment_id}`;

async function nativeCommentsOnce(session,video,limit,required,stopWhen){
 assert.ok(limit===Infinity||Number.isSafeInteger(limit)&&limit>0,'Invalid comment read limit');
 const found=new Map(),reads=[];let observed=false,legacy=false,done=false,nullPage=false;
 const listener=response=>{
  if(done)return;
  const url=new URL(response.url());
  if(response.request().method()!=='GET'||[301,302,303,307,308].includes(response.status())||url.hostname!=='creator.douyin.com')return;
  const old=url.pathname.replace(/\/$/u,'')==='/aweme/v1/creator/comment/list'
   && typeof video.creator_item_id==='string' && url.searchParams.get('item_id')===video.creator_item_id;
  if(!old&&(!url.pathname.replace(/\/$/u,'').endsWith('/web/comment/list/select')||url.searchParams.get('aweme_id')!==video.id))return;
  reads.push((async()=>{
   let data;
   try{data=await response.json();}
   catch(error){
    if(done&&/No resource with given identifier|Response body is not available/u.test(error.message))return;
    throw error;
   }
   assert.equal(data.status_code,0);
   if(old){assert.ok(Array.isArray(data.comment_info_list));legacy=true;observed=true;return;}
   if(data.comments===null){nullPage=true;await write(path.join(__dirname,'native-null-page-20261025.json'),{video_id:video.id,cursor:url.searchParams.get('cursor'),status_code:data.status_code,has_more:data.has_more,total:data.total,comments:data.comments});}
   assert.ok(Array.isArray(data.comments)||data.comments===null&&Number(data.has_more)===0);observed=true;
   for(const c of data.comments||[]){assert.equal(String(c.aweme_id),video.id);assert.match(String(c.cid),/^\d+$/);assert.match(String(c.user?.uid),/^\d+$/);found.set(String(c.cid),{...c,_creator_read:true});}
  })().then(()=>({}),error=>({error})));
 };
 session.context.on('response',listener);
 const capture=async(...args)=>{
  const data=await worker.captureJson(...args);
  const results=await Promise.all(reads),failed=results.find(r=>r.error);if(failed)throw failed.error;
  if(found.size>=limit||required.length&&required.every(id=>found.has(id))||stopWhen?.([...found.values()])){done=true;throw new Error('READ_ONLY_SCAN_LIMIT');}
  return data;
 };
 let failed;
 try{
  // Deliberately absent ID forces the existing guarded UI reader through every page.
  // The hard stop also prevents publication if the mapping ever changes.
  await sendCreatorReply(session,{video_id:video.id,video_title:video.title,video_created_at:video.created_at,
   comment_id:'0',comment_user_id:'1',comment_created_at:1,content:'READ_ONLY_SCAN_20261025',user_name:'READ_ONLY_SCAN_20261025',text:'READ_ONLY'},capture,()=>{throw new Error('READ_ONLY_BEFORE_SUBMIT');});
 }catch(error){failed=error;}
 finally{done=true;session.context.off('response',listener);for(const result of await Promise.all(reads))if(result.error)throw result.error;}
 if(failed&&!/无法唯一映射|READ_ONLY_BEFORE_SUBMIT|READ_ONLY_SCAN_LIMIT/u.test(failed.message))throw failed;
 assert.ok(observed,'必须观察到所选作品的原生读取返回');
 // Legacy Creator IDs are opaque: obtain real numeric IDs from the matching native public page.
 if(legacy)return publicComments.call(session,video,required,{limit,stopWhen});
 if(nullPage&&found.size===0){
  if(typeof session.readPageJson==='function'){
   return publicComments.call(session,video,required,{limit,stopWhen});
  }
  const err=new Error('抖音评论接口偶发返回空页，等待复检。');
  err.nullPageEmpty=true;
  throw err;
 }
 return [...found.values()].slice(0,limit);
}

async function nativeComments(session,video,limit=Infinity,required=[],stopWhen){
 for(let attempt=0;;attempt++){
  try{return await nativeCommentsOnce(session,video,limit,required,stopWhen);}
  catch(error){
   if(error.nullPageEmpty&&attempt>=1&&required.length===0)return [];
   if(attempt||!/必须观察到所选作品的原生读取返回|抖音评论接口偶发返回空页|No resource with given identifier|Response body is not available/u.test(error.message))throw error;
   if(await session.verificationVisible())throw new Error('页面要求人工验证，已停止读取。');
   if(error.nullPageEmpty)await new Promise(r=>setTimeout(r,1500));
  }
 }
}

async function nativeReplies(session,comment){
 if(!comment._creator_read)return publicReplies.call(session,comment);
 const count=Number(comment.reply_comment_total||0),known=comment.reply_comment||[];
 if(!count)return [];
 if(known.some(r=>String(r.user?.uid)===session.config.owner.uid)||known.length>=count)return known;
 const rows=session.page.locator('div[data-comment-id], div.container-sXKyMs').filter({has:session.page.getByText(comment.user.nickname,{exact:true})});
 const matched=await rows.evaluateAll((els,target)=>{
  document.querySelectorAll('[data-bulk-reply-parent]').forEach(e=>e.removeAttribute('data-bulk-reply-parent'));
  const matches=els.filter(el=>{
   const attrId=el.getAttribute('data-comment-id');
   if(attrId&&attrId!==target.cid)return false;
   const k=Object.keys(el).find(k=>k.startsWith('__reactFiber$'));let fiber=k&&el[k];
   for(let i=0;fiber&&i<12;i++,fiber=fiber.return){
    let values=[fiber.memoizedProps];const seen=new Set();
    for(let depth=0;depth<5;depth++){
     const next=[];for(const v of values){if(!v||typeof v!=='object'||seen.has(v))continue;seen.add(v);
      if(String(v.id)===target.cid&&String(v.uid)===target.uid&&String(v.levelOneCid)===target.cid)return true;
      if(String(v.comment_id)===target.cid&&String(v.user_info?.user_id)===target.uid)return true;
      for(const [name,value] of Object.entries(v))if(name!=='_owner'&&value&&typeof value==='object')next.push(value);
     }values=next;
    }
   }return false;
  });
  if(matches.length===1)matches[0].setAttribute('data-bulk-reply-parent',target.cid);return matches.length;
 },{cid:String(comment.cid),uid:String(comment.user.uid)});
 assert.equal(matched,1,'回复父评论必须唯一映射');
 const expand=session.page.locator(`[data-bulk-reply-parent="${comment.cid}"]`).getByText(/^(?:查看|展开)\d+条回复$/u);
 assert.equal(await expand.count(),1,'完整原生回复入口缺失');
 const data=await worker.captureJson(session.context,response=>{
  const url=new URL(response.url());return url.hostname==='creator.douyin.com'&&url.pathname.endsWith('/web/comment/list/reply/')&&url.searchParams.get('comment_id')===String(comment.cid)&&url.searchParams.get('item_id')===String(comment.aweme_id);
 },()=>expand.click(),12000);
 assert.equal(data.status_code,0);const replies=data.comments||[];
 assert.ok(replies.every(r=>String(r.reply_id)===String(comment.cid)&&String(r.aweme_id)===String(comment.aweme_id)),'楼中楼归属不匹配');
 if(!replies.some(r=>String(r.user?.uid)===session.config.owner.uid))assert.ok(!data.has_more&&replies.length===count,'楼中楼未完整读取');
 return replies;
}

async function child(mode){
 const config=await read(path.join(root,'auto-reply.config.json'));assert.equal(config.enabled,true);assert.match(String(config.owner?.uid||''),/^\d+$/u);
 const onceScope=newOnly?await read(onceScopeFile).catch(error=>{if(error.code==='ENOENT')return null;throw error;}):null;
 const latestTen=Boolean(onceScope?.status==='active'&&onceScope.video_count===10&&onceScope.owner_uid===config.owner.uid);
 if(latestTen)config.latest_video_count=10;
 const progress=mode==='--batch'?await read(progressFile):null;
 const excluded=new Set(newOnly&&!latestTen?(await read(baselineFile)).ids:[]);
 const batchState=newOnly&&progress?await read(stateFile):null;
 const batchIds=batchState?new Set(queuedIdsForBatch(progress,batchState,config.max_replies_per_run)):null;
 const focused=Boolean(batchIds&&config.concentrated_replies);
 worker.BrowserSession.prototype.comments=async function(video,needed=[]){
  if(batchIds&&needed.length){
   const comments=await nativeComments(this,video,this.config.max_comments_per_video,needed);
   return comments.filter(c=>needed.includes(String(c.cid))&&!excluded.has(`${video.id}:${c.cid}`));
  }
  if(focused){
   const recent=await nativeComments(this,video,Math.min(40,this.config.max_comments_per_video));
   const fresh=freshComments(recent,video.id,progress,batchState,excluded,config.owner.uid);
   if(fresh.length)return fresh;
  }
  const required=batchIds?[...batchIds].filter(id=>id.startsWith(video.id+':')).map(id=>id.split(':')[1]):[];
  if(batchIds&&!required.length)return [];
  const comments=await nativeComments(this,video,mode==='--newest'?Math.min(40,this.config.max_comments_per_video):newOnly?this.config.max_comments_per_video:Infinity,required);
  if(latestTen&&focused)return freshComments(comments,video.id,progress,batchState,excluded,config.owner.uid);
  return filterComments(comments,video.id,progress,excluded).filter(c=>!batchIds||batchIds.has(`${video.id}:${c.cid}`));
 };
 worker.BrowserSession.prototype.replies=async function(comment){return nativeReplies(this,comment);};
 const summary=await worker.run({...optionsForMode(mode,Boolean(batchIds)),latestTen});
 if(summary.status==='already_running'){process.exitCode=3;return;}
 if(mode==='--newest'){
  console.log(JSON.stringify({phase:'immediate_newest',started_at:summary.started_at,status:summary.status,candidates:summary.candidates,submitted:summary.submitted.length,errors:summary.errors}));
  if(summary.status==='paused'||summary.errors.some(e=>/登录|账号|验证码|人工验证/u.test(e)))throw new Error('登录或验证要求，停止回复');
  return;
 }
 if(mode==='--prepare'){
  assert.ok(['preview_complete','needs_attention'].includes(summary.status),JSON.stringify(summary.errors));
  assert.ok(!summary.errors.some(e=>/登录|账号|验证码|人工验证/u.test(e)),JSON.stringify(summary.errors));
  const directory=path.join(root,'comments-output/auto-runs',summary.started_at.replace(/[:.]/g,'-'));
  const candidates=await read(path.join(directory,'candidates.json')),allowed=new Set(summary.latest_videos.map(v=>v.id));
  assert.ok(allowed.size<=config.latest_video_count&&candidates.every(c=>allowed.has(c.video_id)));
  const lockFile=path.join(root,'browser_data/auto-reply.lock');await waitForWorkerLock(lockFile);
  try{
   const fresh=await read(stateFile);assert.equal(fresh.owner_uid,config.owner.uid);fresh.pending_plans||={};
   const {cached,missing}=worker.partitionPlans(candidates,fresh.pending_plans,config),modelBatches=[];
   const generated=await generatePreparationPlan(config,missing,directory,modelBatches,newOnly);
   const plans=worker.markPlans(worker.validatePlan({replies:[...cached,...generated.replies]},candidates,allowed),config);
   for(const plan of plans)if(!worker.hasRecordedReply(fresh.entries[key(plan)]?.status))fresh.pending_plans[key(plan)]=plan;
   await write(stateFile,fresh);
   await write(progressFile,{scope:summary.check_scope,started_at:new Date().toISOString(),ids:candidates.map(key),videos:summary.latest_videos.map(v=>({id:v.id,title:v.title})),blocked:[],rounds:[],submitted:[],model_batches:modelBatches,prepared:candidates.length,read_errors:summary.errors});
   console.log(JSON.stringify({phase:'prepared',comments:summary.checked,candidates:candidates.length,model_batches:modelBatches,errors:summary.errors}));
  }finally{await fs.unlink(lockFile);}
  return;
 }
 const previousBlocked=progress.blocked.length;
 if(focused){
  const directory=path.join(root,'comments-output/auto-runs',summary.started_at.replace(/[:.]/g,'-'));
  const candidates=await read(path.join(directory,'candidates.json')).catch(error=>{if(error.code==='ENOENT'&&summary.errors.length)return [];throw error;});
  extendProgress(progress,candidates,new Set(summary.latest_videos.map(v=>v.id)));
  if(summary.latest_videos.length)progress.videos=summary.latest_videos.map(v=>({id:v.id,title:v.title}));
 }
 progress.rounds.push({started_at:summary.started_at,status:summary.status,candidates:summary.candidates,submitted:summary.submitted.length,errors:summary.errors});progress.submitted.push(...summary.submitted);
 const state=await read(stateFile);
 const active=new Set(summary.latest_videos.map(v=>v.id));
 if(active.size)for(const id of progress.ids)if(!active.has(id.split(':')[0])&&!progress.blocked.includes(id))progress.blocked.push(id);
 for(const id of progress.ids)if((state.entries[id]?.status==='retryable'&&Date.parse(state.entries[id].attempted_at)>=Date.parse(summary.started_at)||['attempting','unconfirmed'].includes(state.entries[id]?.status))&&!progress.blocked.includes(id))progress.blocked.push(id);
 progress.remaining=progress.ids.filter(id=>!worker.hasRecordedReply(state.entries[id]?.status)&&!progress.blocked.includes(id));progress.updated_at=new Date().toISOString();
 delete progress.finished_at;progress.status=progress.remaining.length?'running':progress.blocked.length?'complete_with_blocks':'complete';
 await write(progressFile,progress);
 if(latestTen&&!progress.remaining.length)await write(onceScopeFile,{...onceScope,status:'complete',finished_at:new Date().toISOString()});
 console.log(JSON.stringify({phase:'batch',status:summary.status,submitted:summary.submitted.length,total_submitted:progress.submitted.length,remaining:progress.remaining.length,blocked:progress.blocked.length,errors:summary.errors}));
 if(state.paused||summary.errors.some(e=>/登录|账号|验证码|人工验证/u.test(e)))throw new Error('登录验证，停止补回，不自动重发');
 if(summary.errors.length&&!summary.submitted.length&&previousBlocked===progress.blocked.length)throw new Error(JSON.stringify(summary.errors));
}

function filterComments(comments,videoId,progress,excluded){
 return comments.filter(c=>{const id=`${videoId}:${c.cid}`;return !excluded.has(id)&&(!progress||progress.ids.includes(id)&&!progress.blocked.includes(id));});
}

function freshComments(comments,videoId,progress,state,excluded,owner){
 return comments.filter(c=>{const id=`${videoId}:${c.cid}`;return !excluded.has(id)&&!progress.blocked.includes(id)&&String(c.user?.uid)!==owner&&!worker.blocksNewReply(state.entries[id]?.status);});
}

function extendProgress(progress,candidates,allowed){
 assert.ok(candidates.every(c=>allowed.has(c.video_id)&&/^\d+$/u.test(c.comment_id)),'Fresh candidate outside authorized videos');
 const seen=new Set(progress.ids);
 for(const candidate of candidates){const id=key(candidate);if(!seen.has(id)){seen.add(id);progress.ids.push(id);}}
 progress.prepared=progress.ids.length;
}

async function generatePreparationPlan(config,missing,directory,modelBatches,onlyNew){
 return worker.generateRoutedPlan(config,onlyNew?missing.slice(0,config.max_replies_per_run):missing,directory,worker.generatePlan,modelBatches);
}

async function waitForWorkerLock(file,delay=1000,timeout=180000){
 const deadline=Date.now()+timeout;
 while(!await worker.takeLock(file)){
  if(Date.now()>=deadline)throw new Error('等待抖音回复任务释放锁超时，未发送。');
  await new Promise(resolve=>setTimeout(resolve,delay));
 }
}

function queuedIdsForBatch(progress,state,limit){
 return progress.ids.filter(id=>!progress.blocked.includes(id)&&!worker.blocksNewReply(state.entries[id]?.status)).slice(0,limit);
}

function optionsForMode(mode,queued){
 return {send:mode!=='--prepare',allFour:mode!=='--newest',newestOnly:mode==='--newest',queuedOnly:queued};
}

function batchRoundLimit(total,size){
 assert.ok(Number.isSafeInteger(size)&&size>0&&size<=8,'Invalid batch size');
 return Math.ceil(total/size)+3;
}

async function bounded(mode){
 return await new Promise((resolve,reject)=>{
  const proc=spawn(process.execPath,[__filename,mode,...(newOnly?['--new-comments']:[])],{cwd:root,windowsHide:true,stdio:'inherit'});
  const timer=setTimeout(()=>{try{execFileSync('taskkill.exe',['/PID',String(proc.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});}catch{}reject(new Error(`${mode} 超过7分钟，进程树已停止`));},420000);
  proc.on('error',error=>{clearTimeout(timer);reject(error);});proc.on('exit',code=>{clearTimeout(timer);[0,3].includes(code)?resolve(code):reject(new Error(`${mode} 退出 ${code}`));});
 });
}

module.exports={nativeComments,nativeReplies,filterComments,freshComments,extendProgress,generatePreparationPlan,queuedIdsForBatch,waitForWorkerLock,optionsForMode,batchRoundLimit,child};
if(require.main===module)(async()=>{
 if(['--prepare','--batch','--newest'].includes(process.argv[2]))return child(process.argv[2]);
 try{
  const previous=await read(controllerLock);assert.ok(Number.isSafeInteger(previous.pid)&&previous.pid>0);
  const command=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`Get-CimInstance Win32_Process -Filter 'ProcessId = ${previous.pid}' | Select-Object -ExpandProperty CommandLine`],{windowsHide:true,encoding:'utf8'});
  if((command.includes('reply-latest-four-20261025.cjs')||command.includes('reply-all-videos-20261030.cjs'))&&!/--batch|--prepare/u.test(command)){console.log('Catch-up controller already running.');return;}
  await fs.unlink(controllerLock);
 }catch(error){if(error.code!=='ENOENT')throw error;}
 const controller=await fs.open(controllerLock,'wx');await controller.writeFile(JSON.stringify({pid:process.pid}));await controller.close();
 const restore=await read(path.join(__dirname,'second-video-task-restore-20261025.json'));
 let complete=false;
 try{
  if(process.argv.includes('--immediate-first'))while(await bounded('--newest')===3)await new Promise(r=>setTimeout(r,10000));
  if(!process.argv.includes('--resume'))while(await bounded('--prepare')===3)await new Promise(r=>setTimeout(r,10000));const prepared=await read(progressFile);
  if(prepared.remaining?.length===0){complete=true;return;}
  const batchSize=(await read(path.join(root,'auto-reply.config.json'))).max_replies_per_run;
  for(let round=0;round<batchRoundLimit(prepared.prepared,batchSize);){if(await bounded('--batch')===3){await new Promise(r=>setTimeout(r,10000));continue;}round++;const p=await read(progressFile);if(!p.remaining.length)break;}
  const p=await read(progressFile);assert.equal(p.remaining.length,0,'还有未处理评论，查看进度记录');p.finished_at=new Date().toISOString();p.status=p.blocked.length?'complete_with_blocks':'complete';await write(progressFile,p);complete=true;
 }finally{
  await fs.unlink(controllerLock).catch(()=>{});
  if(restore.WasEnabled)execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"Enable-ScheduledTask -TaskName 'Douyin-Codex-Reply-Latest4' | Out-Null"],{windowsHide:true});
  if(complete&&!newOnly)execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',"Get-ScheduledTask -TaskName 'Douyin-Codex-Catchup-20261025' -ErrorAction SilentlyContinue | Disable-ScheduledTask | Out-Null"],{windowsHide:true});
 }
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
