const path = require('node:path');
const {restrictReply} = require('./reply-policy.cjs');
const ROOT = __dirname;
const ID = /^[a-f\d]{24}$/u;
const POST_PATH = '/api/sns/web/v1/comment/post';
const noSend = message => Object.assign(new Error(message), {no_submission: true});

function latestXhsVideos(cards, ownerId) {
  if (!ID.test(ownerId) || !Array.isArray(cards)) throw new Error('小红书账号或作品列表无效。');
  const videos = cards.map(card => {
    const note = card.noteCard;
    if (!ID.test(card.id) || note?.user?.userId !== ownerId) throw new Error('小红书作品归属不符。');
    if (!Number.isSafeInteger(note.time) || note.time <= 0) throw new Error('小红书作品发布时间无效。');
    const token = card.xsecToken || note.xsecToken;
    if (note.type === 'video' && (typeof token !== 'string' || !token)) throw new Error('小红书作品缺少页面令牌。');
    return {id: card.id, title: note.displayTitle || '', created_at: note.time, type: note.type,
      url: `https://www.xiaohongshu.com/explore/${card.id}?xsec_token=${encodeURIComponent(token || '')}&xsec_source=pc_user`};
  });
  return [...new Map(videos.filter(v => v.type === 'video').map(v => [v.id, v])).values()]
    .sort((a,b) => b.created_at - a.created_at).slice(0,4);
}

function normalizeComments(thread, videoId) {
  if (!Array.isArray(thread?.list)) throw new Error('小红书评论列表无效。');
  const all = [], seen = new Set();
  for (const root of thread.list) {
    const children = root.subComments || [];
    // The initial API flag stays stale after expansion; Vue updates hasMore.
    const complete = (root.hasMore ?? root.subCommentHasMore) === false && Number(root.subCommentCount) === children.length;
    for (const comment of [root, ...children]) {
      if (!ID.test(comment.id) || !ID.test(comment.userInfo?.userId) || comment.noteId !== videoId || seen.has(comment.id)) throw new Error('小红书评论编号或归属不符。');
      seen.add(comment.id);
      if (comment.invalid || comment.status !== 0) continue;
      const target = children.find(c=>c.id===comment.targetComment?.id);
      const context = comment.id === root.id ? '' : [root, ...(target && target.id!==root.id ? [target] : [])]
        .map(c=>`${c.userInfo?.nickname || ''}: ${c.content || ''}`).join('\n');
      all.push({cid: comment.id, text: comment.content || '', create_time: comment.createTime, thread_context:context,
        user: {uid: comment.userInfo.userId, nickname: comment.userInfo.nickname || ''},
        root_id: root.id, video_id: videoId, thread_complete: complete,
        reply_comment: children.filter(child => child.targetComment?.id === comment.id)
          .map(child => ({cid:child.id, user:{uid:child.userInfo?.userId}}))});
    }
  }
  return all;
}

function matchesXhsPost(body, item) {
  return body?.note_id === item.video_id && body?.target_comment_id === item.comment_id && body?.content === item.text;
}

function xhsAcknowledgement(body, item, ownerId) {
  const comment = body?.data?.comment;
  if (body?.success !== true || body.code !== 0 || !ID.test(comment?.id)
    || comment.note_id !== item.video_id || comment.user_info?.user_id !== ownerId
    || comment.target_comment?.id !== item.comment_id || comment.content !== item.text) {
    throw new Error('小红书原始发送返回未精确确认目标和文案，已隔离，不自动重发。');
  }
  return {status:'submitted', reply_id:comment.id, parent_comment_id:item.comment_id, video_id:item.video_id,
    text:comment.content, acknowledged:true, verified:false, route:'xiaohongshu_native_ui', submitted_at:new Date().toISOString()};
}

class XhsSession {
  constructor(config, headful = false) { this.config = config; this.headful = headful; }
  async open() {
    const {chromium} = require('./auto-reply.cjs').loadPlaywright();
    this.context = await chromium.launchPersistentContext(path.join(ROOT,'browser_data/xhs-profile'), {
      executablePath:this.config.edge_path, headless:!this.headful, args:['--no-proxy-server','--mute-audio'],
      viewport:{width:1280,height:1000}, timeout:45000,
    });
    this.page = this.context.pages()[0] || await this.context.newPage();
    this.page.setDefaultTimeout(15000);
  }
  async close() { await this.context?.close(); }
  async verificationVisible() {
    return this.page.locator('[class*="captcha"], iframe[src*="captcha"], .verify-modal').filter({visible:true}).count().then(n=>n>0);
  }
  async assertIdentity() {
    const identity = await this.page.evaluate(() => {
      const info = window.__INITIAL_STATE__?.user?.userInfo;
      const me = info?.value ?? info?._value ?? info;
      return {uid:me?.userId,guest:me?.guest};
    });
    if (identity.guest || !identity.uid) throw Object.assign(noSend('小红书登录失效，需要重新扫码。'),{code:'AUTH_REQUIRED'});
    if (identity.uid !== this.config.owner.uid) throw noSend('小红书登录账号不匹配，停止处理。');
    if (await this.verificationVisible()) throw noSend('小红书出现验证码或人工验证，停止处理。');
  }
  async navigate(url, ready, argument) {
    for (let attempt=0; attempt<2; attempt++) {
      try {
        await this.page.goto(url,{waitUntil:'domcontentloaded',timeout:35000});
        await this.page.waitForFunction(ready,argument,{timeout:15000});
        await this.assertIdentity();
        return;
      } catch (error) {
        if (error.no_submission || attempt || !/Timeout|net::ERR_(CONNECTION_CLOSED|CONNECTION_RESET|EMPTY_RESPONSE)/u.test(`${error.name} ${error.message}`)) throw error;
        await this.assertIdentity();
      }
    }
  }
  async latest() {
    const ownerId=this.config.owner.uid;
    if (!ID.test(ownerId)) throw noSend('未配置已登录的小红书账号。');
    await this.navigate(`https://www.xiaohongshu.com/user/profile/${ownerId}`,()=>{
      const u=window.__INITIAL_STATE__?.user;
      const un=v=>v?.value??v?._value??v;
      return un(u?.activeTab)?.query==='note' && Array.isArray(un(u?.notes)?.[0]) && un(u?.userPageData)?.result?.success;
    });
    const cards=await this.page.evaluate(()=>{const n=window.__INITIAL_STATE__.user.notes;return JSON.parse(JSON.stringify((n.value??n._value??n)[0]));});
    this.videos=latestXhsVideos(cards,ownerId);
    return this.videos;
  }
  async detail(video) {
    if (!this.videos?.some(v=>v.id===video.id && v.created_at===video.created_at)) throw noSend('小红书作品不在本轮最新四条视频内。');
    await this.navigate(video.url,id=>Boolean(window.__INITIAL_STATE__?.note?.noteDetailMap?.[id]?.comments?.firstRequestFinish),video.id);
    return this.readDetail(video);
  }
  async readDetail(video) {
    await this.assertIdentity();
    const detail=await this.page.evaluate(id=>{
      const entry=window.__INITIAL_STATE__?.note?.noteDetailMap?.[id];
      if (!entry) return null;
      return JSON.parse(JSON.stringify({note:{id:entry.note.noteId,uid:entry.note.user.userId,title:entry.note.title,time:entry.note.time,type:entry.note.type},comments:entry.comments}));
    },video.id);
    if (!detail || detail.note.uid!==this.config.owner.uid || detail.note.id!==video.id || detail.note.type!=='video'
      || detail.note.title.trim()!==video.title.trim() || detail.note.time!==video.created_at) throw noSend('小红书作品身份、标题或发布时间改变。');
    return detail;
  }
  async comments(video, requiredIds=[]) {
    let detail=await this.detail(video), previous='';
    for (let round=0;round<20;round++) {
      const comments=normalizeComments(detail.comments,video.id);
      const needed=detail.comments.list.filter(root=>(root.hasMore ?? root.subCommentHasMore));
      let expanded=false;
      for (const root of needed) {
        const parent=this.page.locator(`#comment-${root.id}`).locator('..');
        const button=parent.locator('.show-more').filter({hasText:/^展开\s*(?:\d+\s*条|更多)回复$/u}).first();
        await button.waitFor({state:'visible',timeout:5000});
        await button.click();
        await this.page.waitForFunction(({videoId,rootId,count})=>{
          const root=window.__INITIAL_STATE__?.note?.noteDetailMap?.[videoId]?.comments?.list?.find(c=>c.id===rootId);
          return root && ((root.subComments?.length || 0)>count || (root.hasMore??root.subCommentHasMore)===false);
        },{videoId:video.id,rootId:root.id,count:root.subComments?.length || 0},{timeout:10000});
        expanded=true;
      }
      const enough=comments.length>=this.config.max_comments_per_video || (requiredIds.length && requiredIds.every(id=>comments.some(c=>c.cid===id)));
      if (!expanded && (!detail.comments.hasMore || enough)) return comments;
      if (!expanded) {
        const last=this.page.locator('.comment-item').last();
        if (await last.count()) await last.scrollIntoViewIfNeeded();
        await this.page.locator('.note-scroller, .comments-container').evaluateAll(nodes=>{for(const el of nodes)el.scrollTop=el.scrollHeight;});
      }
      await this.page.waitForTimeout(600);
      detail=await this.readDetail(video);
      const marker=JSON.stringify([detail.comments.cursor,detail.comments.list.map(r=>[r.id,r.subComments?.length,r.hasMore??r.subCommentHasMore])]);
      if (marker===previous) return normalizeComments(detail.comments,video.id);
      previous=marker;
    }
    return normalizeComments(detail.comments,video.id);
  }
  async replies(comment) {
    if (!comment.thread_complete) throw noSend('小红书现有回复尚未读全，本轮不发送。');
    return comment.reply_comment;
  }
  async send(item) {
    let transmitted=false,request=null,blocked='',cancelResponse,rejectResponse;
    const video=this.videos.find(v=>v.id===item.video_id);
    const routePattern='**/api/sns/web/v1/comment/post*';
    const guard=async route=>{
      const outgoing=route.request();
      if (outgoing.method()!=='POST') return route.continue();
      let body;
      try {body=outgoing.postDataJSON();} catch {}
      try {await this.assertIdentity();} catch(error) {blocked=error.message;await route.abort();rejectResponse?.(error);return;}
      if (request || !matchesXhsPost(body,item)) {blocked='小红书实际发送请求的作品、目标评论或文案不匹配，已阻止。';await route.abort();rejectResponse?.(noSend(blocked));return;}
      if (this.beforeSubmit) {blocked='取证模式：实际发送前已阻止。';await this.beforeSubmit(body);await route.abort();rejectResponse?.(noSend(blocked));return;}
      request=outgoing;transmitted=true;
      await route.fallback();
    };
    try {
      if (!video) throw noSend('小红书目标视频不在授权范围。');
      const detail=await this.readDetail(video);
      const fresh=normalizeComments(detail.comments,video.id).find(c=>c.cid===item.comment_id);
      if (!fresh || fresh.text!==item.content || (fresh.thread_context || '')!==(item.thread_context || '') || fresh.user.uid!==item.comment_user_id || fresh.user.nickname!==item.user_name
        || fresh.create_time!==item.comment_created_at || video.created_at!==item.video_created_at) throw noSend('小红书评论身份或正文改变。');
      const replies=await this.replies(fresh);
      if (fresh.user.uid===this.config.owner.uid || replies.some(r=>r.user.uid===this.config.owner.uid)) throw noSend('小红书该评论为本人发布或已经回复。');
      const safe=restrictReply(item,{action:'reply',text:item.text,reason:item.reason});
      if (safe.text!==item.text) throw noSend('小红书文案未通过发送前限制。');
      const row=this.page.locator(`#comment-${item.comment_id}`);
      if (await row.count()!==1 || await row.locator(`.author .name[data-user-id="${item.comment_user_id}"]`).count()!==1) throw noSend('小红书评论行映射不唯一。');
      await row.locator('.right .interactions .reply').click();
      const input=this.page.locator('div.input-box div.content-edit p.content-input');
      await input.fill(item.text);
      if (await input.innerText()!==item.text) throw noSend('小红书编辑器文案不匹配。');
      await this.context.route(routePattern,guard);
      const response=new Promise((resolve,reject)=>{
        rejectResponse=reject;
        const timer=setTimeout(()=>reject(new Error(blocked||'小红书未收到原始发送返回，已隔离，不自动重发。')),15000);
        const listener=async r=>{if(r.request()!==request)return;let body;try{body=await r.json();if(!r.ok())throw new Error(`小红书发送返回 HTTP ${r.status()}。`);resolve(xhsAcknowledgement(body,item,this.config.owner.uid));}catch(e){e.details={http_status:r.status(),response:body};reject(e);}finally{cleanup();}};
        const cleanup=()=>{clearTimeout(timer);this.page.off('response',listener);};
        cancelResponse=cleanup;
        this.page.on('response',listener);
      });
      response.catch(()=>{});
      await this.page.locator('div.bottom button.submit').click();
      return await response;
    } catch(error) {
      if (!transmitted) error.no_submission=true;
      throw error;
    } finally {cancelResponse?.();await this.context.unroute(routePattern,guard).catch(()=>{});}
  }
}

module.exports={latestXhsVideos,normalizeComments,matchesXhsPost,xhsAcknowledgement,XhsSession};
