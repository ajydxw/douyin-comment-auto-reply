const test=require('node:test');
const assert=require('node:assert/strict');
const {latestXhsVideos,normalizeComments,matchesXhsPost,xhsAcknowledgement,XhsSession}=require('../xhs-session.cjs');
const owner='111111111111111111111111', viewer='222222222222222222222222', id='333333333333333333333333', cid='444444444444444444444444', rid='555555555555555555555555';
const card=(id,time,type='video',uid=owner)=>({id,xsecToken:'token',noteCard:{type,time,displayTitle:'视频',user:{userId:uid}}});
const comment=(extra={})=>({id:cid,noteId:id,userInfo:{userId:viewer,nickname:'访客'},content:'哈喽',createTime:1,status:0,subCommentCount:'0',subComments:[],subCommentHasMore:false,...extra});
const item={video_id:id,comment_id:cid,content:'哈喽',user_name:'访客',comment_user_id:viewer,comment_created_at:1,video_created_at:10,text:'哈喽，欢迎来串门😂',reason:''};
const ack=(extra={})=>({success:true,code:0,data:{comment:{id:rid,note_id:id,user_info:{user_id:owner},target_comment:{id:cid},content:item.text,...extra}}});

test('XHS scope is newest four videos by time, excluding image posts and pinned older videos',()=>{
  const ids=['a','b','c','d','e','f'].map(n=>n.repeat(24));
  const cards=[card(ids[0],1),card(ids[1],6),card(ids[2],5),card(ids[3],4),card(ids[4],3),card(ids[5],2),card('0'.repeat(24),99,'normal')];
  assert.deepEqual(latestXhsVideos(cards,owner).map(v=>v.id),ids.slice(1,5));
  assert.throws(()=>latestXhsVideos([card(id,1,'video',viewer)],owner),/归属/);
  assert.throws(()=>latestXhsVideos([card(id,NaN)],owner),/时间/);
  assert.throws(()=>latestXhsVideos([{...card(id,1),xsecToken:''}],owner),/令牌/);
});

test('XHS preserves short comments, emoji and new nested replies after an author reply',()=>{
  const root=comment({subCommentCount:'2',subComments:[comment({id:rid,userInfo:{userId:owner},targetComment:{id:cid}}),comment({id:'6'.repeat(24),targetComment:{id:rid},content:'[飞吻R]'})]});
  const all=normalizeComments({list:[root]},id);
  assert.equal(all.length,3);assert.equal(all[0].text,'哈喽');assert.equal(all[0].reply_comment[0].user.uid,owner);
  assert.equal(all[2].text,'[飞吻R]');assert.deepEqual(all[2].reply_comment,[]);assert.equal(all[2].thread_complete,true);
  assert.throws(()=>normalizeComments({list:[comment({noteId:'7'.repeat(24)})]},id),/归属/);
  assert.throws(()=>normalizeComments({list:[comment(),comment()]},id),/归属/);
});

test('XHS incomplete reply threads are retryable and never treated as fully read',async()=>{
  const s=new XhsSession({});const c=normalizeComments({list:[comment({subCommentCount:'2',subCommentHasMore:true})]},id)[0];
  await assert.rejects(s.replies(c),/尚未读全/);
  const loaded=normalizeComments({list:[comment({subCommentCount:'1',subCommentHasMore:true,hasMore:false,
    subComments:[comment({id:rid,targetComment:{id:cid}})]})]},id);
  assert.equal(loaded[0].thread_complete,true);
  assert.match(loaded[1].thread_context,/哈喽/);
});

test('XHS matches exact native parent, note, content and original acknowledgement',()=>{
  assert.equal(matchesXhsPost({note_id:id,target_comment_id:cid,content:item.text},item),true);
  for(const wrong of [{note_id:cid},{target_comment_id:id},{content:'wrong'}])assert.equal(matchesXhsPost({note_id:id,target_comment_id:cid,content:item.text,...wrong},item),false);
  assert.equal(xhsAcknowledgement(ack(),item,owner).verified,false);
  for(const wrong of [{note_id:cid},{target_comment:{id}},{user_info:{user_id:viewer}},{content:'wrong'},{id:''}])assert.throws(()=>xhsAcknowledgement(ack(wrong),item,owner),/隔离/);
  assert.throws(()=>xhsAcknowledgement({...ack(),code:1},item,owner));
  assert.throws(()=>xhsAcknowledgement({...ack(),success:false},item,owner));
});

test('XHS native UI publishes once, blocks changed payloads and isolates rejected responses',async t=>{
  const {chromium}=require('../auto-reply.cjs').loadPlaywright();
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  t.after(()=>browser.close());
  for(const scenario of ['success','wrong_parent','changed_text','server_rejected','wrong_response_parent','wrong_owner','already_replied','preflight']){
    await t.test(scenario,async()=>{
      const context=await browser.newContext();let posts=0;
      try{
        const root=comment();
        if(scenario==='already_replied')Object.assign(root,{subCommentCount:'1',subComments:[comment({id:rid,userInfo:{userId:owner},targetComment:{id:cid}})]});
        const state={user:{userInfo:{userId:scenario==='wrong_owner'?viewer:owner,guest:false}},note:{noteDetailMap:{[id]:{note:{noteId:id,user:{userId:owner},title:'视频',time:10,type:'video'},comments:{list:[root],hasMore:false}}}}};
        await context.route('**/*',async route=>{
          if(new URL(route.request().url()).pathname==='/api/sns/web/v1/comment/post'){
            posts++;
            const body=scenario==='server_rejected'?{success:false,code:403}:ack(scenario==='wrong_response_parent'?{target_comment:{id}}:{});
            await route.fulfill({contentType:'application/json',body:JSON.stringify(body)});return;
          }
          await route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8"><body><div id="comment-${cid}"><div class="right"><div class="author"><a class="name" data-user-id="${viewer}">访客</a></div><div class="interactions"><button class="reply">回复</button></div></div></div><div class="input-box"><div class="content-edit"><p class="content-input" contenteditable="true"></p></div></div><div class="bottom"><button class="submit">发送</button></div><script>
            window.__INITIAL_STATE__=${JSON.stringify(state)};
            document.querySelector('.submit').onclick=()=>fetch('/api/sns/web/v1/comment/post',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({note_id:'${id}',target_comment_id:'${scenario==='wrong_parent'?id:cid}',content:${scenario==='changed_text'?"'changed'":"document.querySelector('.content-input').innerText"},at_users:[]})}).catch(()=>{});
          </script></body>`});
        });
        const s=new XhsSession({owner:{uid:owner}});s.context=context;s.page=await context.newPage();s.page.setDefaultTimeout(1500);
        s.videos=[{id,title:'视频',created_at:10}];await s.page.goto('https://fixture.invalid/',{timeout:10000});
        if(scenario==='preflight')s.beforeSubmit=async()=>{};
        if(scenario==='success') {const r=await s.send(item);assert.equal(r.acknowledged,true);assert.equal(r.verified,false);}
        else await assert.rejects(s.send(item),error=>{
          assert.equal(Boolean(error.no_submission),!['server_rejected','wrong_response_parent'].includes(scenario));return true;
        });
        assert.equal(posts,['success','server_rejected','wrong_response_parent'].includes(scenario)?1:0);
      }finally{await context.close();}
    });
  }
});

test('XHS waits for a delayed thread expansion button and asynchronous child data before returning comments',async t=>{
  const {chromium}=require('../auto-reply.cjs').loadPlaywright();
  const browser=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  const root=comment({subCommentCount:'1',hasMore:true,subCommentHasMore:true});
  const state={user:{userInfo:{userId:owner,guest:false}},note:{noteDetailMap:{[id]:{note:{noteId:id,user:{userId:owner},title:'视频',time:10,type:'video'},comments:{list:[root],hasMore:false,firstRequestFinish:true}}}}};
  await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8"><body><div class="parent-comment"><div id="comment-${cid}" class="comment-item">哈喽</div></div><script>
    window.__INITIAL_STATE__=${JSON.stringify(state)};
    setTimeout(()=>{const b=document.createElement('div');b.className='show-more';b.innerText='展开 1 条回复';b.onclick=()=>setTimeout(()=>{const r=window.__INITIAL_STATE__.note.noteDetailMap['${id}'].comments.list[0];r.subComments=[${JSON.stringify(comment({id:rid,targetComment:{id:cid}}))}];r.hasMore=false;b.remove();},800);document.querySelector('.parent-comment').append(b);},250);
  </script></body>`}));
  const s=new XhsSession({owner:{uid:owner},max_comments_per_video:100});s.context=context;s.page=await context.newPage();
  const v={id,title:'视频',created_at:10,url:'https://fixture.invalid/'};s.videos=[v];
  const comments=await s.comments(v,[rid]);
  assert.deepEqual(comments.map(c=>c.cid),[cid,rid]);assert.equal(comments[0].thread_complete,true);
});
