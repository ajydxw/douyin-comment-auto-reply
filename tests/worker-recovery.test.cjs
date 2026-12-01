const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');

async function fixture(t,comments){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'douyin-recovery-test-'));
  t.after(async()=>{
    assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('douyin-recovery-test-'));
    await fs.rm(root,{recursive:true,force:true});
  });
  for(const file of ['auto-reply.cjs','reply-policy.cjs','comment-images.cjs'])await fs.copyFile(path.resolve(__dirname,'..',file),path.join(root,file));
  await fs.writeFile(path.join(root,'auto-reply.config.json'),JSON.stringify({enabled:true,latest_video_count:4,
    owner:{uid:'owner'},model:'gpt-6.1-terra',complex_model:'gpt-6.1-terra',secondary_interval_minutes:30,max_replies_per_run:8,reply_interval_seconds:0,
    codex_path:process.execPath})); // Accidental model calls fail locally instead of spending quota.
  const stateFile=path.join(root,'browser_data/auto-reply-state.json');
  await fs.mkdir(path.dirname(stateFile));
  const read=async()=>JSON.parse(await fs.readFile(stateFile,'utf8'));
  const write=async state=>fs.writeFile(stateFile,JSON.stringify(state));
  await write({version:1,owner_uid:'owner',entries:{}});
  const worker=require(path.join(root,'auto-reply.cjs'));
  const submissions=[];
  Object.assign(worker.BrowserSession.prototype,{
    open:async function(){this.page={screenshot:async()=>{}};},close:async()=>{},
    latest:async()=>['777','776','775','774'].map(id=>({id,title:'像素宠物',url:`https://fixture.invalid/video/${id}`})),
    comments:async()=>comments,replies:async()=>[],
    send:async item=>{submissions.push(item);return{status:'submitted',text:item.text,parent_comment_id:item.comment_id,acknowledged:true,verified:false};},
  });
  return{root,worker,read,write,submissions};
}

const comment=(id,text='')=>({cid:id,text,user:{uid:'viewer',nickname:'测试用户'}});
const cached=(content='好可爱')=>({video_id:'777',comment_id:'1',video_title:'像素宠物',user_name:'测试用户',content,
  action:'reply',text:'它负责可爱，我负责被拿捏😂',reason:'',reply_epoch:'terra-20261027-v1'});

test('an image waits for paid text across videos and is posted on its own video using the cached draft',async t=>{
  const {PassThrough}=require('node:stream'), {EventEmitter}=require('node:events');
  const calls=[];let failNext=false;
  t.mock.method(require('node:child_process'),'spawn',(_file,args)=>{
    const child=new EventEmitter();
    child.stdout=new PassThrough();child.stderr=new PassThrough();
    child.stdin={end:async prompt=>{
      const videos=JSON.parse(prompt.trim().split('\n').at(-1));
      calls.push({videos,args});
      if(failNext) { failNext=false;child.emit('exit',1);return; }
      const replies=videos.flatMap(v=>v.comments.map(c=>({video_id:v.video_id,comment_id:c.comment_id,
        action:'reply',text:c.attached_image?'小猫这一歪头，我先投降。':'被它萌到了～',reason:''})));
      await fs.writeFile(args[args.indexOf('-o')+1],JSON.stringify({replies}));
      child.stdout.write(Buffer.from('tokens used\n1,234\n'));child.emit('exit',0);
    }};
    return child;
  });
  const f=await fixture(t,[]), configFile=path.join(f.root,'auto-reply.config.json');
  const config=JSON.parse(await fs.readFile(configFile,'utf8'));
  await fs.writeFile(configFile,JSON.stringify({...config,pure_image_piggyback:true}));
  const images=require(path.join(f.root,'comment-images.cjs'));
  let thumbs=0;
  t.mock.method(images,'withThumbnail',async (_context,selection,file,generate)=>{
    if (!selection) return generate();
    thumbs++;
    const c=selection.candidate;
    return generate({file,key:c.image_key,video_id:c.video_id,comment_id:c.comment_id});
  });
  const photo={...comment('2','[图片表情]'),aweme_id:'776',create_time:101,
    image_list:[{origin_url:{uri:'asset/cat'},thumb_url:{url_list:['https://img.douyinpic.com/cat.jpg']}}]};
  let ordinary=[{...comment('1','好可爱'),aweme_id:'777',create_time:100}];
  f.worker.BrowserSession.prototype.comments=async v=>v.id==='776'?[photo]:v.id==='777'?ordinary:[];
  const run=videoId=>f.worker.run({send:true,queuedOnly:true,allVideos:true,videoId});
  assert.equal((await run('776')).status,'waiting_for_text');
  assert.ok((await f.read()).waiting_images['776:2']);assert.equal(calls.length,0);assert.equal(thumbs,0);
  const state=await f.read();state.pending_plans={'777:1':cached()};await f.write(state);
  assert.equal((await run('777')).cached_plans,1);assert.equal(calls.length,0);assert.equal(thumbs,0);
  ordinary=[{...comment('3','这猫在想什么？'),aweme_id:'777',create_time:102}];
  const mixed=await run('777');assert.deepEqual(mixed.errors,[]);
  assert.equal(mixed.image_mode,'pure_images_with_text');assert.equal(calls.length,1);assert.equal(thumbs,1);
  assert.deepEqual(calls[0].videos.map(v=>[v.video_id,...v.comments.map(c=>c.attached_image||0)]),[['777',0],['776',1]]);
  assert.equal(calls[0].args.filter(x=>x==='--image').length,1);
  const genDir=path.dirname(calls[0].args[calls[0].args.indexOf('-o')+1]);
  const marker=JSON.parse(await fs.readFile(path.join(genDir,'batch-input.json'),'utf8'));
  assert.equal(marker.images,1);assert.equal(marker.text_comments,1);
  assert.equal(mixed.submitted.length,1);assert.equal(mixed.submitted[0].comment_id,'3');
  assert.equal((await f.read()).pending_plans['776:2'].image_used,true);
  assert.equal((await run('776')).cached_plans,1);assert.equal(calls.length,1);assert.equal(thumbs,1);
  const saved=await f.read();assert.equal(saved.entries['776:2'].image_used,true);assert.equal(saved.entries['776:2'].acknowledged,true);
  assert.deepEqual(saved.waiting_images,{});assert.equal((await run('776')).status,'no_new_comments');
  assert.equal(f.submissions.filter(c=>c.comment_id==='2').length,1);
  photo.cid='4';ordinary=[{...ordinary[0],cid:'5'}];
  assert.equal((await run('776')).status,'waiting_for_text');
  failNext=true;assert.equal((await run('777')).status,'needs_attention');
  assert.equal((await f.read()).waiting_images['776:4'].vision_attempted,true);
  assert.equal((await run('777')).status,'complete');assert.equal(calls.length,3);
  assert.equal(calls[2].args.includes('--image'),false);assert.equal(thumbs,2);
  assert.equal((await run('776')).cached_plans,1);assert.equal(calls.length,3);
  assert.equal((await f.read()).entries['776:4'].reason,'fallback:image_unavailable');
});

test('discovery refreshes works without scanning comments; an idle queued batch leaves the ledger untouched',async t=>{
  const f=await fixture(t,[]), config=JSON.parse(await fs.readFile(path.join(f.root,'auto-reply.config.json'),'utf8'));
  const session=new f.worker.BrowserSession(config), reads=[], reuse=[];
  session.open=async()=>{session.page={isClosed:()=>false};};
  session.latest=async options=>{reuse.push(options.reuse);return [{id:'777'},{id:'776'}];};
  session.comments=async video=>{reads.push(video.id);return [];};
  const file=path.join(f.root,'browser_data','auto-reply-state.json');
  await fs.utimes(file,1,1);
  const before=(await fs.stat(file)).mtimeMs;
  const options={allVideos:true,queuedOnly:true,session,keepSession:true};
  try{
    const discovery=await f.worker.run({...options,discoverOnly:true});
    assert.equal(discovery.status,'preview_complete');assert.equal(discovery.check_scope,'works_only');
    assert.deepEqual(discovery.latest_videos.map(v=>v.id),['777','776']);
    assert.deepEqual(discovery.checked_video_ids,[]);assert.deepEqual(reads,[]);
    const idle=await f.worker.run({...options,send:true,videoId:'776'});
    assert.equal(idle.status,'no_new_comments');assert.deepEqual(reads,['776']);assert.deepEqual(reuse,[false,true]);
    assert.equal((await fs.stat(file)).mtimeMs,before);assert.deepEqual(f.submissions,[]);
    session.comments=async()=>[comment('10')];session.replies=async()=>[{user:{uid:'owner'}}];
    const observed=await f.worker.run({...options,send:true,videoId:'776'});
    assert.equal(observed.status,'no_new_comments');assert.equal((await f.read()).entries['776:10'].status,'already_replied');
  }finally{await f.worker.releaseSession(session);}
});

test('a failed ledger write after an acknowledgement preserves the receipt without sending twice',async t=>{
  const f=await fixture(t,[comment('1')]), file=path.join(f.root,'browser_data','auto-reply-state.json');
  let sends=0,injected=false;
  f.worker.BrowserSession.prototype.send=async()=>{
    assert.equal((await f.read()).entries['777:1'].status,'attempting');
    sends++;
    return {status:'submitted',acknowledged:true,reply_id:'receipt-1'};
  };
  const rename=fs.rename;
  t.mock.method(fs,'rename',async(from,to)=>{
    if(to===file&&sends&&!injected){injected=true;throw Error('temporary write failure');}
    return rename(from,to);
  });
  const first=await f.worker.run({send:true,newestOnly:true});
  assert.deepEqual(first.errors,['temporary write failure']);
  const entry=(await f.read()).entries['777:1'];
  assert.equal(entry.status,'submitted');assert.equal(entry.acknowledged,true);assert.equal(entry.reply_id,'receipt-1');
  assert.equal((await f.worker.run({send:true,newestOnly:true})).status,'no_new_comments');assert.equal(sends,1);
});

test('reused browser retains the exclusive lock across batches and releases it on shutdown',async t=>{
 const f=await fixture(t,[]),config=JSON.parse(await fs.readFile(path.join(f.root,'auto-reply.config.json'),'utf8'));
 const session=new f.worker.BrowserSession(config);let opens=0,closes=0,reads=0;
 session.open=async()=>{opens++;session.page={isClosed:()=>false};};session.close=async()=>{closes++;};
 session.latest=async()=>{reads++;return [{id:'777',title:'宠物'}];};
 try{
  const first=await f.worker.run({send:true,session,keepSession:true});
  const second=await f.worker.run({send:true,session,keepSession:true});
  assert.equal(first.browser_reused,false);assert.equal(second.browser_reused,true);
  assert.equal(opens,1);assert.equal(closes,0);assert.equal(reads,2);
  assert.equal((await f.worker.run({send:true})).status,'already_running');
  assert.ok(second.phase_timings_ms.read_profile>=0);assert.ok(second.total_ms>=0);
 }finally{await f.worker.releaseSession(session);}
 assert.equal(closes,1);assert.equal(session.workerLock,null);
 assert.equal((await f.worker.run({send:true})).status,'no_new_comments');
});

test('failed reused batch closes the browser and next batch opens a new session',async t=>{
 const f=await fixture(t,[]),config=JSON.parse(await fs.readFile(path.join(f.root,'auto-reply.config.json'),'utf8'));
 const session=new f.worker.BrowserSession(config);let opens=0,closes=0,fail=false;
 session.open=async()=>{opens++;session.page={isClosed:()=>false};};session.close=async()=>{closes++;};
 session.latest=async()=>{if(fail)throw Error('read timeout');return [{id:'777',title:'宠物'}];};
 try{
  await f.worker.run({send:true,session,keepSession:true});fail=true;
  assert.equal((await f.worker.run({send:true,session,keepSession:true})).status,'needs_attention');
  assert.equal(closes,1);assert.equal(session.workerLock,null);fail=false;
  assert.equal((await f.worker.run({send:true,session,keepSession:true})).browser_reused,false);assert.equal(opens,2);
 }finally{await f.worker.releaseSession(session);}
});

test('reused browser rejects changed owner and a replaced lock',async t=>{
 const f=await fixture(t,[]),file=path.join(f.root,'auto-reply.config.json'),config=JSON.parse(await fs.readFile(file,'utf8'));
 const session=new f.worker.BrowserSession(config);session.open=async()=>{session.page={isClosed:()=>false};};
 try{
  await f.worker.run({send:true,session,keepSession:true});
  await fs.writeFile(file,JSON.stringify({...config,owner:{uid:'other'}}));
  await assert.rejects(f.worker.run({send:true,session,keepSession:true}),/账号不匹配/);
  await fs.writeFile(file,JSON.stringify(config));
  await fs.writeFile(session.workerLock,JSON.stringify({pid:99999999}));
  await assert.rejects(f.worker.run({send:true,session,keepSession:true}),/工作锁失效/);
 }finally{await fs.writeFile(path.join(f.root,'browser_data/auto-reply.lock'),JSON.stringify({pid:process.pid}));await f.worker.releaseSession(session);}
 assert.equal(f.submissions.length,0);
});

test('fresh comment ownership failure stops a reused browser before any send',async t=>{
 const f=await fixture(t,[]),config=JSON.parse(await fs.readFile(path.join(f.root,'auto-reply.config.json'),'utf8'));
 const session=new f.worker.BrowserSession(config);session.open=async()=>{session.page={isClosed:()=>false};};
 try{
  await f.worker.run({send:true,session,keepSession:true});
  session.comments=async()=>{throw Error('创作者中心登录账号与授权账号不一致。');};
  const result=await f.worker.run({send:true,session,keepSession:true});
  assert.equal(result.status,'needs_attention');assert.equal(session.workerLock,null);assert.equal(f.submissions.length,0);
 }finally{if(session.workerLock)await f.worker.releaseSession(session);}
});

for(const count of [5,6])test(`Douyin includes video ${count}, keeps deduplication and rejects unauthorized counts`,async t=>{
  const f=await fixture(t,[]),configFile=path.join(f.root,'auto-reply.config.json');
  const config=JSON.parse(await fs.readFile(configFile,'utf8'));
  config.latest_video_count=count;await fs.writeFile(configFile,JSON.stringify(config));
  const checked=[];
  f.worker.BrowserSession.prototype.latest=async function(){
    return f.worker.latestVideos(['1','2','3','4','5','6','7'].map((id,i)=>({aweme_id:id,create_time:7-i,author:{uid:'owner'},video:{}})),this.config.owner.uid,this.config.latest_video_count);
  };
  f.worker.BrowserSession.prototype.comments=async video=>{checked.push(video.id);return video.id===String(count)?[comment(`${count}1`)]:[];};
  const first=await f.worker.run({send:true,allFour:true});
  assert.equal(first.check_scope,count===6?'latest_six':'latest_five');assert.equal(first.status,'complete');
  const expected=Array.from({length:count},(_,i)=>String(i+1));
  assert.deepEqual(first.checked_video_ids,expected);
  assert.equal(f.submissions.length,1);assert.equal(f.submissions[0].video_id,String(count));
  checked.length=0;
  const second=await f.worker.run({send:true,allFour:true});
  assert.equal(second.status,'no_new_comments');assert.equal(f.submissions.length,1);
  assert.deepEqual(checked,expected);
  for(const invalid of [0,7,'6']){
    config.latest_video_count=invalid;await fs.writeFile(configFile,JSON.stringify(config));
    await assert.rejects(f.worker.run({send:true}),/仅支持/);
  }
});

test('XHS checks all four videos every run and keeps state, locks and output separate from Douyin',async t=>{
  const f=await fixture(t,[]);
  await fs.copyFile(path.resolve(__dirname,'../xhs-session.cjs'),path.join(f.root,'xhs-session.cjs'));
  const config=JSON.parse(await fs.readFile(path.join(f.root,'auto-reply.config.json'),'utf8'));
  Object.assign(config,{platform:'xiaohongshu',interval_minutes:10,secondary_interval_minutes:10});
  await fs.writeFile(path.join(f.root,'xhs-reply.config.json'),JSON.stringify(config));
  const {XhsSession}=require(path.join(f.root,'xhs-session.cjs'));
  const checked=[];
  for(const method of ['open','close','latest','replies','send'])XhsSession.prototype[method]=f.worker.BrowserSession.prototype[method];
  XhsSession.prototype.comments=async video=>{checked.push(video.id);return [];};
  const before=await f.read();
  for(let i=0;i<2;i++){
    const r=await f.worker.run({send:true,platform:'xiaohongshu',newestOnly:true});
    assert.equal(r.check_scope,'latest_four');assert.equal(r.status,'no_new_comments');assert.deepEqual(r.model_batches,[]);
  }
  assert.deepEqual(checked,['777','776','775','774','777','776','775','774']);
  assert.deepEqual(await f.read(),before);
  const state=JSON.parse(await fs.readFile(path.join(f.root,'browser_data/xhs-reply-state.json'),'utf8'));
  assert.equal(state.owner_uid,'owner');
  const status=JSON.parse(await fs.readFile(path.join(f.root,'comments-output/xhs-reply-status.json'),'utf8'));
  assert.equal(status.status,'no_new_comments');
  await assert.rejects(fs.access(path.join(f.root,'browser_data/xhs-reply.lock')),{code:'ENOENT'});
  config.interval_minutes=5;await fs.writeFile(path.join(f.root,'xhs-reply.config.json'),JSON.stringify(config));
  await assert.rejects(f.worker.run({send:true,platform:'xiaohongshu'}),/每10分钟/);
  for(const count of [5,6]){
    config.interval_minutes=10;config.latest_video_count=count;
    await fs.writeFile(path.join(f.root,'xhs-reply.config.json'),JSON.stringify(config));
    await assert.rejects(f.worker.run({send:true,platform:'xiaohongshu'}),/小红书仍限最新4条/);
  }
});

test('queued comment sends do not claim a fresh complete video scan',async t=>{
  const f=await fixture(t,[comment('1')]),state=await f.read();
  state.last_full_check_at='2026-10-25T00:00:00Z';await f.write(state);
  const result=await f.worker.run({send:true,allFour:true,queuedOnly:true});
  assert.equal(result.check_scope,'queued_comments');assert.equal(result.status,'complete');
  assert.ok(f.submissions.length);assert.equal((await f.read()).last_full_check_at,state.last_full_check_at);
});

test('preserves an observed reply and skips it without querying replies or generating again',async t=>{
  const f=await fixture(t,[comment('1','好可爱')]);const state=await f.read();
  const previous={status:'published_observed',reply_id:'99',text:'已确认可见',verified:true};
  state.entries['777:1']=previous;await f.write(state);
  f.worker.BrowserSession.prototype.replies=async()=>{throw new Error('observed reply must stay deduplicated');};
  const result=await f.worker.run({send:true,newestOnly:true});
  assert.equal(result.status,'no_new_comments');assert.equal(result.candidates,0);assert.deepEqual(result.model_batches,[]);
  assert.equal(f.submissions.length,0);assert.deepEqual((await f.read()).entries['777:1'],previous);
});

test('reuses an ordinary cached plan without launching the model',async t=>{
  const f=await fixture(t,[comment('1','好可爱')]);
  const state=await f.read();state.pending_plans={'777:1':cached()};await f.write(state);
  const result=await f.worker.run({send:true,newestOnly:true});
  assert.equal(result.status,'complete');assert.equal(result.cached_plans,1);assert.deepEqual(result.model_batches,[]);
  assert.equal(f.submissions[0].text,cached().text);assert.equal((await f.read()).pending_plans['777:1'],undefined);
});

test('does not publish a cached draft from an older model after switching to Terra',async t=>{
  const f=await fixture(t,[comment('1','好可爱')]);const state=await f.read();
  const previous={...cached()};delete previous.reply_epoch;state.pending_plans={'777:1':previous};await f.write(state);
  const result=await f.worker.run({send:true,newestOnly:true});
  assert.equal(result.status,'needs_attention');assert.equal(result.cached_plans,0);assert.equal(f.submissions.length,0);
  assert.equal((await f.read()).pending_plans['777:1'].text,previous.text);
});

test('forwards the freshly read viewer replies to native preflight',async t=>{
  const f=await fixture(t,[comment('1','好可爱')]);const state=await f.read();
  state.pending_plans={'777:1':cached()};await f.write(state);
  const replies=[{cid:'9',reply_id:'1',aweme_id:'777',user:{uid:'123'}}];
  f.worker.BrowserSession.prototype.replies=async()=>replies;
  const result=await f.worker.run({send:true,newestOnly:true});
  assert.equal(result.status,'complete');assert.deepEqual(f.submissions[0].existing_replies,replies);
});

test('discards a cached plan when the comment changes',async t=>{
  const f=await fixture(t,[comment('1')]);const state=await f.read();
  state.pending_plans={'777:1':cached()};await f.write(state);
  const result=await f.worker.run({send:true,newestOnly:true});
  assert.equal(result.status,'complete');assert.equal(result.cached_plans,0);
  assert.equal(f.submissions[0].text,'补一句具体想问啥，我接着聊～');
});

test('keeps the generated plan when the read before sending fails',async t=>{
  const f=await fixture(t,[comment('1')]);let reads=0;
  f.worker.BrowserSession.prototype.comments=async()=>{if(++reads===2)throw new Error('read timed out');return[comment('1')];};
  const first=await f.worker.run({send:true,newestOnly:true});
  assert.equal(first.status,'needs_attention');assert.equal(f.submissions.length,0);
  assert.ok((await f.read()).pending_plans['777:1']);
  const second=await f.worker.run({send:true,newestOnly:true});
  assert.equal(second.status,'complete');assert.equal(second.cached_plans,1);assert.equal(f.submissions.length,1);
});

test('an ambiguous submission blocks only that comment and other comments continue on the next run',async t=>{
  const f=await fixture(t,[comment('1'),comment('2')]);let attempts=0;
  f.worker.BrowserSession.prototype.send=async item=>{
    attempts++;if(item.comment_id==='1')throw new Error('发送返回空或无效数据');
    f.submissions.push(item);return{status:'submitted',text:item.text,verified:false};
  };
  assert.equal((await f.worker.run({send:true,newestOnly:true})).status,'needs_attention');
  const saved=await f.read();assert.equal(saved.entries['777:1'].status,'unconfirmed');assert.notEqual(saved.paused,true);
  const second=await f.worker.run({send:true,newestOnly:true});
  assert.equal(second.status,'complete');assert.equal(attempts,2);assert.equal(f.submissions[0].comment_id,'2');
});

test('a captcha still pauses further submissions',async t=>{
  const f=await fixture(t,[comment('1'),comment('2')]);let attempts=0;
  f.worker.BrowserSession.prototype.send=async()=>{attempts++;throw new Error('页面要求人工验证');};
  assert.equal((await f.worker.run({send:true,newestOnly:true})).status,'needs_attention');
  assert.equal((await f.read()).paused,true);
  assert.equal((await f.worker.run({send:true,newestOnly:true})).status,'paused');assert.equal(attempts,1);
});

test('a failure before clicking stays retryable and does not block other comments',async t=>{
  const f=await fixture(t,[comment('1'),comment('2')]);let blocked=true;
  f.worker.BrowserSession.prototype.send=async item=>{
    if(item.comment_id==='1'&&blocked)throw Object.assign(new Error('work not ready'),{no_submission:true});
    f.submissions.push(item);return{status:'submitted',text:item.text,verified:false};
  };
  const first=await f.worker.run({send:true,newestOnly:true});
  assert.equal(first.status,'needs_attention');assert.equal((await f.read()).entries['777:1'].status,'retryable');
  assert.deepEqual(f.submissions.map(item=>item.comment_id),['2']);blocked=false;
  assert.equal((await f.worker.run({send:true,newestOnly:true})).status,'complete');
  assert.deepEqual(f.submissions.map(item=>item.comment_id),['2','1']);
});

test('a busy worker does not report a successful scheduled check',async t=>{
  const f=await fixture(t,[]);
  await fs.writeFile(path.join(f.root,'browser_data/auto-reply.lock'),JSON.stringify({pid:process.pid}));
  const execFile=require('node:util').promisify(require('node:child_process').execFile);
  await assert.rejects(execFile(process.execPath,[path.join(f.root,'auto-reply.cjs'),'--send'],{windowsHide:true}),error=>{
    assert.equal(error.code,1);assert.equal(JSON.parse(error.stdout).status,'already_running');return true;
  });
});

test('a video excluded after planning is not submitted and its cached plan is removed',async t=>{
  const f=await fixture(t,[comment('1')]);let reads=0;
  f.worker.BrowserSession.prototype.comments=async()=>{
    if(++reads===2){
      const configFile=path.join(f.root,'auto-reply.config.json');
      const config=JSON.parse(await fs.readFile(configFile,'utf8'));config.excluded_video_ids=['777'];
      await fs.writeFile(configFile,JSON.stringify(config));
    }
    return[comment('1')];
  };
  const result=await f.worker.run({send:true,newestOnly:true});
  assert.equal(result.status,'complete');assert.equal(f.submissions.length,0);
  assert.equal(result.skipped[0].reason,'user_excluded_video');
  assert.equal((await f.read()).pending_plans['777:1'],undefined);
});

test('a paused scheduled run exits with an error instead of reporting success',async t=>{
  const f=await fixture(t,[]);const state=await f.read();state.paused=true;state.paused_reason='页面要求人工验证';await f.write(state);
  const execFile=require('node:util').promisify(require('node:child_process').execFile);
  await assert.rejects(execFile(process.execPath,[path.join(f.root,'auto-reply.cjs'),'--send'],{windowsHide:true}),error=>{
    assert.equal(error.code,1);assert.equal(JSON.parse(error.stdout).status,'paused');return true;
  });
});

test('a failed older video read does not prevent replying on the newest video',async t=>{
  const f=await fixture(t,[]);
  f.worker.BrowserSession.prototype.comments=async video=>{
    if(video.id==='776')throw new Error('older page timed out');
    return video.id==='777'?[comment('1')]:[];
  };
  const first=await f.worker.run({send:true,allFour:true});
  assert.equal(first.status,'needs_attention');assert.equal(first.submitted.length,1);
  assert.equal(f.submissions[0].video_id,'777');assert.match(first.errors[0],/776/);
  assert.equal((await f.read()).last_full_check_at,undefined);
  f.worker.BrowserSession.prototype.comments=async()=>[];
  const second=await f.worker.run({send:true});
  assert.equal(second.check_scope,'latest_four');assert.equal(second.status,'no_new_comments');
  assert.ok((await f.read()).last_full_check_at);
});

test('a failed newest read does not prevent replying on the other three videos, but authentication failures stop',async t=>{
  for(const reason of ['network read timeout','登录已失效','出现验证码','账号不匹配']){
    const f=await fixture(t,[]);
    f.worker.BrowserSession.prototype.comments=async video=>{
      if(video.id==='777')throw new Error(reason);
      return video.id==='776'?[comment('1')]:[];
    };
    const result=await f.worker.run({send:true,allFour:true});
    assert.equal(result.status,'needs_attention');assert.equal((await f.read()).last_full_check_at,undefined);
    assert.equal(result.submitted.length,reason==='network read timeout'?1:0);
    if(result.submitted.length)assert.equal(result.submitted[0].video_id,'776');
  }
});
