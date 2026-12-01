const test=require('node:test'),assert=require('node:assert/strict');
const {sendCreatorReply}=require('../creator-reply.cjs'),{captureJson}=require('../auto-reply.cjs');
const pw=require('../auto-reply.cjs').loadPlaywright();
for(const scenario of ['success','wrong_uid','wrong_parent','empty_control','wrong_control','rejected','wrong_response_text','wrong_request_parent'])test(`legacy API in modern Creator layout: ${scenario}`,async()=>{
 const browser=await pw.chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true,args:['--no-proxy-server']});
 const context=await browser.newContext();let posts=0,submitting=0;
 const item={video_id:'777',video_title:'旧视频',video_created_at:1792210893,comment_id:'123',comment_user_id:'456',comment_created_at:1792251968,content:'你好',user_name:'测试用户',text:'你好呀😂'};
 const native={comment_id:'@comment',create_time:String(item.comment_created_at),text:item.content,level:1,is_author:false,reply_count:0,user_info:{screen_name:item.user_name,user_id:'@viewer'}};
 const props={id:'@comment',levelOneCid:scenario==='wrong_parent'?'@other':'@comment',uid:scenario==='wrong_uid'?'@other':'@viewer',username:item.user_name,content:item.content};
 await context.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.pathname==='/creator-micro/interactive/comment')return route.fulfill({contentType:'text/html',body:`<!doctype html><meta charset="utf-8">
   <div><p>旧视频</p><p>发布于2026年10月17日 12:21</p></div>
   <div class="container-sXKyMs"><span>测试用户</span><span onclick="document.querySelector('[contenteditable]').hidden=false">回复</span>
   <div contenteditable="true" hidden oninput="sync(this)"></div><button onclick="send()">发送</button></div>
   <script>
   const row=document.querySelector('.container-sXKyMs'),editor=document.querySelector('[contenteditable]');
   row.__reactFiber$fixture={memoizedProps:${JSON.stringify(props)}};
   editor.__reactFiber$fixture={memoizedProps:{html:'',onChange:()=>{}}};let text='';
   function sync(el){text=el.innerText;el.__reactFiber$fixture.memoizedProps.html=${scenario==='empty_control'?"''":scenario==='wrong_control'?"'other'":'el.innerHTML'};}
   function send(){fetch('/aweme/v1/creator/comment/reply/',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({comment_Id:${JSON.stringify(scenario==='wrong_request_parent'?'@other':'@comment')},text})});}
   fetch('/web/api/media/user/info/');fetch('/aweme/v1/creator/comment/list/?item_id=@owned');</script>`});
  if(url.pathname==='/web/api/media/user/info/')return route.fulfill({json:{user:{uid:'999'}}});
  if(url.pathname==='/aweme/v1/creator/comment/list/')return route.fulfill({json:{status_code:0,comment_info_list:[native]}});
  if(url.pathname==='/aweme/v1/creator/comment/reply/'){
   posts++;return route.fulfill({json:{status_code:scenario==='rejected'?1:0,comment_info:{comment_id:'@reply',level:2,is_author:true,text:scenario==='wrong_response_text'?'other':item.text}}});
  }
  return route.abort();
 });
 try{
  const page=await context.newPage(),session={page,context,config:{owner:{uid:'999'}},verificationVisible:async()=>false};
  const bounded=(ctx,predicate,action,timeout)=>captureJson(ctx,predicate,action,timeout===20000?300:timeout);
  const result=sendCreatorReply(session,item,bounded,()=>{submitting++});
  if(scenario==='success'){
   const reply=await result;assert.equal(reply.acknowledged,true);assert.equal(reply.native_parent_comment_id,'@comment');assert.equal(reply.parent_comment_id,'123');
  }else await assert.rejects(result);
  assert.equal(posts,['success','rejected','wrong_response_text','wrong_request_parent'].includes(scenario)?1:0);assert.equal(submitting,posts);
 }finally{await browser.close();}
});
