const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const worker=require('../auto-reply.cjs'),creator=require('../creator-reply.cjs');
const nativeResponse=(url,data,status=200)=>({url:()=>url,request:()=>({method:()=> 'GET'}),status:()=>status,ok:()=>status===200,json:async()=>data,headers:()=>({})});
creator.sendCreatorReply=async(session,item,capture,beforeSubmit)=>{
 assert.throws(beforeSubmit,/READ_ONLY_BEFORE_SUBMIT/);
 const old=session.scenario!=='modern',url=old
  ? 'https://creator.douyin.com/aweme/v1/creator/comment/list/?item_id='+encodeURIComponent(session.scenario==='wrong_item'?'@other':'@owned')
  : 'https://creator.douyin.com/web/comment/list/select/?aweme_id=777';
 const data=old?{status_code:0,comment_info_list:[]}:{status_code:0,has_more:0,comments:[row('1')]};
 if(session.scenario==='invalid_old')data.comment_info_list=null;
 if(session.scenario==='rejected')data.status_code=1;
 session.context.emit('response',nativeResponse(url,{},301));
 session.context.emit('response',nativeResponse(url,data));
 if(session.scenario==='owner_changed')throw Error('创作者中心登录账号与授权账号不一致。');
 throw Error('创作者评论无法唯一映射，或已有回复，未发送。');
};
const {nativeComments,nativeReplies}=require('../.runtime/reply-latest-four-20261025.cjs');
const row=id=>({cid:id,aweme_id:'777',user:{uid:'123',nickname:'viewer'},text:id,create_time:1});
const video={id:'777',creator_item_id:'@owned',url:'https://www.douyin.com/video/777'};
function fixture(scenario='legacy'){
 const session=new worker.BrowserSession({owner:{uid:'999'},max_comments_per_video:2});
 session.scenario=scenario;session.context=new EventEmitter();session.reads=0;session.scrolls=0;
 session.verificationVisible=async()=>false;
 session.context.waitForEvent=(name,{predicate})=>new Promise(resolve=>{
  const listener=r=>{if(predicate(r)){session.context.off(name,listener);resolve(r)}};session.context.on(name,listener);
 });
 session.readPageJson=async(url,predicate)=>{
  session.reads++;assert.equal(url,video.url);
  assert.ok(predicate(nativeResponse('https://www.douyin.com/aweme/v1/web/comment/list/?aweme_id=777&cursor=0',{})));
  const comments=scenario==='empty'?null:[row('1'),row('2')];
  if(scenario==='wrong_public')comments[0].aweme_id='778';
  return {comments,has_more:scenario==='empty'?0:1};
 };
 session.row=()=>({waitFor:async()=>{},scrollIntoViewIfNeeded:async()=>{},evaluate:async()=>{
  session.scrolls++;
  const cursor=session.scrolls*2,data={status_code:0,comments:cursor===2?[row('3'),row('4')]:[row('5')],has_more:cursor===2?1:0};
  session.context.emit('response',nativeResponse(`https://www.douyin.com/aweme/v1/web/comment/list/?aweme_id=777&cursor=${cursor}`,data));
 }});
 return session;
}
test('legacy item IDs stay paired with the verified owner and numeric video ID',()=>{
 const work={item_id_plain:'777',item_id:'@owned',anchor_user_id:'999',media_type:4,title:'video',create_time:'发布于2026年10月14日 12:00'};
 assert.equal(worker.latestCreatorVideos([work],'999')[0].creator_item_id,'@owned');
 assert.throws(()=>worker.latestCreatorVideos([work],'998'),/账号/);
});
test('legacy reader obtains real IDs across all pages despite the normal configured cap',async()=>{
 const s=fixture();assert.deepEqual((await nativeComments(s,video)).map(c=>c.cid),['1','2','3','4','5']);
 assert.equal(s.reads,1);assert.equal(s.scrolls,2);assert.equal(s.context.listenerCount('response'),0);
});
test('legacy required IDs and eligible batch limits stop further pagination',async()=>{
 for(const needed of [[],['3']]){
  const s=fixture();const rows=await nativeComments(s,video,Infinity,needed,needed.length?undefined:rows=>rows.some(c=>c.cid==='3'));
  assert.equal(rows.length,4);assert.equal(s.scrolls,1);
 }
 const s=fixture();assert.equal((await nativeComments(s,video,1)).length,1);assert.equal(s.scrolls,0);
});
test('empty legacy video completes only after an exact native empty public read',async()=>{
 const s=fixture('empty');assert.deepEqual(await nativeComments(s,video),[]);assert.equal(s.reads,1);
});
test('final page still signals a full batch so remaining candidates stay queued',async()=>{
 const s=fixture();let limited=false;
 const rows=await nativeComments(s,video,Infinity,[],rows=>limited=rows.length>=5);
 assert.equal(rows.length,5);assert.equal(limited,true);
});
for(const scenario of ['wrong_item','invalid_old','rejected','owner_changed','wrong_public'])test(`legacy fallback rejects ${scenario}`,async()=>{
 const s=fixture(scenario);await assert.rejects(nativeComments(s,video));
 assert.equal(s.reads,scenario==='wrong_public'?1:0);assert.equal(s.context.listenerCount('response'),0);
});
test('modern native reads retain their path and public replies use existing ownership logic',async()=>{
 const s=fixture('modern'),rows=await nativeComments(s,video);
 assert.equal(rows[0]._creator_read,true);assert.equal(s.reads,0);
 const replies=[{cid:'9',reply_id:'1',user:{uid:'999'}}];
 assert.deepEqual(await nativeReplies(s,{...row('1'),reply_comment_total:1,reply_comment:replies}),replies);
});
