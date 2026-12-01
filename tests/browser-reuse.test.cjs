const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createBatchProcess}=require('../.runtime/reusable-batch-process.cjs');

async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'douyin-browser-reuse-'));
 t.after(async()=>{assert.equal(path.dirname(root),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('douyin-browser-reuse-'));await fs.rm(root,{recursive:true,force:true});});
 return root;
}

test('batch host reuses one process, resets the watchdog per batch and serializes work',async t=>{
 const root=await fixture(t),file=path.join(root,'host.cjs');
 await fs.writeFile(file,`process.on('message',({mode})=>{if(mode==='close')return process.exit(0);setTimeout(()=>process.send({code:process.pid}),600);});`);
 const host=createBatchProcess(file,1200);
 try{
  const first=host.run('batch');await assert.rejects(host.run('batch'),/already running/);
  const pid=await first;assert.equal(await host.run('batch'),pid);assert.equal(await host.run('batch'),pid);
  await host.close();assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
 }finally{await host.close();}
});

test('hung batch kills the entire process tree and a later batch starts cleanly',async t=>{
 const root=await fixture(t),file=path.join(root,'host.cjs'),pids=path.join(root,'pids.json');
 await fs.writeFile(file,`const fs=require('fs'),{spawn}=require('child_process');process.on('message',({mode})=>{if(mode==='close')return process.exit(0);if(mode==='hang'){const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{windowsHide:true,stdio:'ignore'});fs.writeFileSync(${JSON.stringify(pids)},JSON.stringify([process.pid,c.pid]));}else process.send({code:process.pid});});`);
 const host=createBatchProcess(file,1200);
 try{
  await assert.rejects(host.run('hang'),{code:'BATCH_TIMEOUT'});
  const old=JSON.parse(await fs.readFile(pids,'utf8'));for(const pid of old)assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
  assert.ok(!old.includes(await host.run('batch')));
 }finally{await host.close();}
});

test('works cache expires, refreshes on discovery and reapplies current exclusions',async t=>{
 const root=await fixture(t);
 for(const f of ['auto-reply.cjs','reply-policy.cjs','comment-images.cjs'])await fs.copyFile(path.join(__dirname,'..',f),path.join(root,f));
 await fs.writeFile(path.join(root,'creator-reply.cjs'),`exports.calls=0;exports.readCreatorWorks=async session=>{exports.calls++;session.workListCoverage={reported_total:3,returned:2,complete:false};return [{item_id_plain:'1',anchor_user_id:'123',create_time:'发布于2026年11月09日 12:00',media_type:4,title:'A'},{item_id_plain:'2',anchor_user_id:'123',create_time:'发布于2026年11月08日 12:00',media_type:4,title:'B'}];};`);
 const creator=require(path.join(root,'creator-reply.cjs')),{BrowserSession}=require(path.join(root,'auto-reply.cjs'));
 const session=new BrowserSession({owner:{uid:'123'},all_published_videos:true});
 assert.equal((await session.latest({reuse:true})).length,2);assert.equal(creator.calls,1);
 session.workListCoverage=null;
 session.config.excluded_video_ids=['2'];assert.equal((await session.latest({reuse:true})).length,1);assert.equal(creator.calls,1);
 assert.deepEqual(session.workListCoverage,{reported_total:3,returned:2,complete:false});
 session.worksCache.at-=600000;await session.latest({reuse:true});assert.equal(creator.calls,2);
 await session.latest();assert.equal(creator.calls,3);
 session.config.owner={uid:'999'};await assert.rejects(session.latest({reuse:true}),/账号.*不一致/);assert.equal(creator.calls,4);
});

test('all-video controller performs discovery and batches in one reusable worker and shuts it down',async t=>{
 const root=await fixture(t),runtime=path.join(root,'.runtime');await fs.mkdir(runtime);await fs.mkdir(path.join(root,'browser_data'));
 for(const f of ['reply-all-videos-20261030.cjs','reusable-batch-process.cjs'])await fs.copyFile(path.join(__dirname,'../.runtime',f),path.join(runtime,f));
 await fs.writeFile(path.join(runtime,'reply-latest-four-20261025.cjs'),'exports.nativeComments=async()=>[];exports.nativeReplies=async()=>[];');
 await fs.writeFile(path.join(root,'auto-reply.config.json'),JSON.stringify({enabled:true,owner:{uid:'10000000001'},video_scope:'all',interval_minutes:10,max_replies_per_run:4}));
 await fs.writeFile(path.join(root,'browser_data/auto-reply-state.json'),JSON.stringify({entries:{}}));
 await fs.writeFile(path.join(runtime,'all-videos-progress-20261030.json'),JSON.stringify({owner_uid:'10000000001',pending:[],completed:[],deferred:{},blocked:[],rounds:[],submitted:[]}));
 await fs.writeFile(path.join(root,'auto-reply.cjs'),`const fs=require('fs'),calls=[];let identity;exports.BrowserSession=class{constructor(config){this.config=config}};exports.takeLock=async()=>true;exports.releaseSession=async()=>fs.writeFileSync(__dirname+'/closed.json',JSON.stringify({pid:process.pid}));exports.run=async o=>{if(!o.keepSession||identity&&identity!==o.session)throw Error('session replaced');identity=o.session;calls.push({pid:process.pid,video:o.videoId,discoverOnly:o.discoverOnly});fs.writeFileSync(__dirname+'/calls.json',JSON.stringify(calls));return {status:o.send?'no_new_comments':'preview_complete',latest_videos:['1','2','3'].map(id=>({id,title:id})),started_at:new Date().toISOString(),finished_at:new Date().toISOString(),errors:[],skipped:[],submitted:[]};};`);
 const execFile=require('node:util').promisify(require('node:child_process').execFile);
 await execFile(process.execPath,[path.join(runtime,'reply-all-videos-20261030.cjs')],{cwd:root,windowsHide:true,timeout:15000});
 const calls=JSON.parse(await fs.readFile(path.join(root,'calls.json'),'utf8'));
 assert.equal(calls.length,4);assert.equal(new Set(calls.map(c=>c.pid)).size,1);assert.equal(calls[0].discoverOnly,true);assert.ok(calls.slice(1).every(c=>c.discoverOnly===false));
 const progress=JSON.parse(await fs.readFile(path.join(runtime,'all-videos-progress-20261030.json'),'utf8'));assert.deepEqual(progress.completed,['1','2','3']);assert.equal(progress.status,'complete');
 assert.equal(JSON.parse(await fs.readFile(path.join(root,'closed.json'),'utf8')).pid,calls[0].pid);
});
