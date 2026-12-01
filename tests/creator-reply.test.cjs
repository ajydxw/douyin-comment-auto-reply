const test = require('node:test');
const assert = require('node:assert/strict');
const {sendCreatorReply, readCreatorWorks} = require('../creator-reply.cjs');
const {captureJson} = require('../auto-reply.cjs');
const {DEFAULT_REPLY,OLD_TOPIC_REPLY} = require('../reply-policy.cjs');
const playwright = require('../auto-reply.cjs').loadPlaywright();

for (const scenario of ['success', 'controlled_empty', 'fill_redraw', 'serialized_text', 'serialized_missing_char', 'serialized_operator', 'serialized_extra_newline', 'serialized_extra_space', 'serialized_wrong_parent', 'reanswer_success', 'reanswer_wrong_parent', 'reanswer_wrong_count', 'reanswer_wrong_text', 'reanswer_missing_id', 'reanswer_invalid_count', 'code_longline', 'code_multiline', 'emoji_image', 'same_name_rows', 'no_trailing_slash', 'select_work', 'all_recent_work', 'wrong_owner', 'wrong_native_id', 'rejection', 'empty_body', 'wrong_text', 'not_author', 'existing_reply', 'wrong_time', 'wrong_request_parent', 'auth_required']) {
  test(`creator native reply: ${scenario}`, async () => {
    const browser = await playwright.chromium.launch({
      executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--no-proxy-server'],
    });
    const context = await browser.newContext();
    let posts = 0, navigations = 0, submitting = 0, gets = 0;
    const item = {video_id: '777', video_title: '像素 宠物', video_created_at: 1792210893,
      comment_id: '123', content: '好可爱', user_name: '测试用户', comment_created_at: 1792251968,
      comment_user_id: '456', text: '它负责可爱😂'};
    if (scenario === 'emoji_image') item.content = '[赞][赞][赞]';
    if (scenario === 'code_longline') item.text = 'print("Hello from the comment section, Python!")';
    if (scenario === 'code_multiline') item.text = 'for i in range(3):\n    print(i)\nprint("完成")';
    const serialized = scenario.startsWith('serialized_');
    if (serialized) item.text = '<script>let f=a=>a>=3;\nif(a<3)f(a)</script>';
    let postText = serialized ? item.text.replace(/[\r\n]/gu, '').replace(/</gu, '＜').replace(/>/gu, '＞') : item.text;
    if (serialized) postText = postText.replace('=＞', '=>');
    if (scenario === 'serialized_missing_char') postText = postText.slice(1);
    if (scenario === 'serialized_operator') postText = postText.replace('＞=', '＜=');
    if (scenario === 'serialized_extra_newline') postText = postText.replace('let', '\nlet');
    if (scenario === 'serialized_extra_space') postText += ' ';
    const reanswerOf = scenario.startsWith('reanswer_') ? {
      reply_id: scenario === 'reanswer_missing_id' ? '' : 'old-fallback',
      text: scenario === 'reanswer_wrong_text' ? '其他回复' : DEFAULT_REPLY,
      native_parent_comment_id: scenario === 'reanswer_wrong_parent' ? '@other' : '@native',
      reply_count: scenario === 'reanswer_wrong_count' ? 2 : scenario === 'reanswer_invalid_count' ? 0 : 1,
    } : null;
    const invalidAuthorization = ['reanswer_wrong_text', 'reanswer_missing_id', 'reanswer_invalid_count'].includes(scenario);
    const native = {comment_id: '@native', text: item.content, create_time: String(item.comment_created_at),
      user_info: {screen_name: item.user_name}, level: 1, reply_count: scenario === 'existing_reply' || reanswerOf ? 1 : 0};
    if (scenario === 'wrong_time') native.create_time = '1';
    await context.route('**/*', async route => {
      if (route.request().method() === 'GET') gets++;
      const url = new URL(route.request().url());
      if (url.pathname === '/creator-micro/interactive/comment') {
        navigations++;
        if (scenario === 'auth_required') return route.fulfill({contentType: 'text/html',
          body: '<meta charset="utf-8"><h1>扫码登录</h1><button>密码登录</button><script>history.replaceState(null,"","/login")</script>'});
        const work = '<div><p>像素  宠物</p><p>发布于2026年10月17日 12:21</p></div>';
        return route.fulfill({contentType: 'text/html', body: `<!doctype html><html><meta charset="utf-8"><body>
          ${['select_work', 'all_recent_work'].includes(scenario) ? '<div>其他作品</div>' : work}
          <button onclick="document.querySelector('[role=dialog]').hidden=false">选择作品</button>
          <div role="dialog" hidden><div onclick="fetch('/aweme/v1/creator/comment/list/?selected=1');this.parentElement.hidden=true">${work}</div></div>
          <li class="cmt-li-fixture"><h4>测试用户</h4><pre>${scenario === 'emoji_image' ? '<img alt="" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==">' : '好可爱'}</pre>
          ${native.reply_count ? '<button onclick="fetch(\'/unexpected-expand\')">展开1条回复</button>' : ''}
          <span onclick="document.querySelector('[contenteditable]').hidden=false">回复</span>
          <textarea hidden></textarea><div contenteditable="true" oninput="sync(this)" hidden></div><button onclick="send()">发送</button></li>
          ${scenario === 'same_name_rows' ? '<li class="cmt-li-fixture" id="other"><h4>测试用户</h4><pre>好可爱</pre><span>回复</span></li>' : ''}
          <script>
          const row=document.querySelector('li');
          row.__reactFiber$fixture={memoizedProps:{comment:{comment_id:${JSON.stringify(scenario === 'wrong_native_id' ? '@other' : '@native')}}}};
          if(document.getElementById('other'))document.getElementById('other').__reactFiber$fixture={
            memoizedProps:{comment:{comment_id:'@other'}},return:{memoizedProps:{comments:[{comment_id:'@native'},{comment_id:'@other'}]}}};
          if(${JSON.stringify(scenario === 'wrong_native_id')})row.__reactFiber$fixture.return={memoizedProps:{comments:[{comment_id:'@native'}]}};
          fetch('/web/api/media/user/info/');fetch('/aweme/v1/creator/comment/list/');
          function sync(editor){const row=editor.closest('li');row.querySelector('textarea').value=${scenario === 'controlled_empty' ? "''" : serialized ? JSON.stringify(postText) : 'editor.innerText'};
            if(${JSON.stringify(scenario === 'fill_redraw')}){const next=row.cloneNode(true);next.removeAttribute('data-auto-reply-comment');
              next.__reactFiber$fixture=row.__reactFiber$fixture;next.querySelector('textarea').value=row.querySelector('textarea').value;row.replaceWith(next);window.redrawn=true}}
          function send(){fetch('/aweme/v1/creator/comment/reply${scenario === 'no_trailing_slash' ? '' : '/'}',{method:'POST',headers:{'content-type':'application/json'},
            body:JSON.stringify({comment_Id:${JSON.stringify(['wrong_request_parent', 'serialized_wrong_parent'].includes(scenario) ? '@other' : '@native')},text:document.querySelector('textarea').value})});}
          </script></body></html>`});
      }
      let body;
      if (url.pathname === '/web/api/media/user/info/') body = {user: {uid: scenario === 'wrong_owner' ? 'other' : 'owner'}};
      else if (url.pathname === '/aweme/v1/creator/comment/list/') body = {status_code: 0, comment_info_list: [native]};
      else if (url.pathname.replace(/\/$/u, '') === '/aweme/v1/creator/comment/reply') {
        posts++;
        assert.equal(route.request().postDataJSON().text, postText);
        if (scenario === 'empty_body') return route.fulfill({contentType: 'application/json', body: ''});
        body = {status_code: scenario === 'rejection' ? 1 : 0, status_msg: '拒绝', comment_info: {
          comment_id: '@reply', level: 2, is_author: scenario !== 'not_author', text: scenario === 'wrong_text' ? 'wrong' : postText,
        }};
      } else return route.abort();
      return route.fulfill({contentType: 'application/json', body: JSON.stringify(body)});
    });
    try {
      const page = await context.newPage();
      const boundedCapture = (ctx, predicate, action, timeout) => captureJson(ctx, predicate, action,
        timeout === 20000 && (scenario === 'wrong_request_parent' || serialized && scenario !== 'serialized_text') ? 300 : timeout);
      const result = sendCreatorReply({page, context, config: {owner: {uid: 'owner'}, all_published_videos: scenario === 'all_recent_work'}, verificationVisible: async () => false}, item, boundedCapture, async () => { submitting++; }, reanswerOf);
      if (['success', 'fill_redraw', 'serialized_text', 'reanswer_success', 'code_longline', 'code_multiline', 'emoji_image', 'same_name_rows', 'no_trailing_slash', 'select_work', 'all_recent_work'].includes(scenario)) {
        const submission = await result;
        assert.equal(submission.status, 'submitted');
        assert.equal(submission.parent_comment_id, '123');
        assert.equal(submission.native_parent_comment_id, '@native');
        assert.equal(submission.acknowledged, true);
        assert.equal(submission.verified, false);
        assert.equal(submission.text, postText);
        assert.equal(submission.requested_text, serialized ? item.text : undefined);
      } else if (scenario === 'auth_required') await assert.rejects(result, {code: 'AUTH_REQUIRED'});
      else await assert.rejects(result);
      assert.equal(navigations, invalidAuthorization ? 0 : 1);
      assert.equal(posts, ['success', 'fill_redraw', 'serialized_text', 'serialized_wrong_parent', 'reanswer_success', 'code_longline', 'code_multiline', 'emoji_image', 'same_name_rows', 'no_trailing_slash', 'select_work', 'all_recent_work', 'rejection', 'empty_body', 'wrong_text', 'not_author', 'wrong_request_parent'].includes(scenario) ? 1 : 0);
      assert.equal(submitting, posts);
      if (scenario === 'all_recent_work') assert.equal(gets, 4);
      if (scenario.startsWith('code_')) assert.equal(gets, 3);
      if (reanswerOf) assert.equal(gets, invalidAuthorization ? 0 : 3);
      if (serialized) assert.equal(gets, 3);
      if (['controlled_empty', 'fill_redraw'].includes(scenario)) assert.equal(gets, 3);
      if (scenario === 'fill_redraw') assert.equal(await page.evaluate(() => window.redrawn), true);
    } finally { await browser.close(); }
  });
}

for (const scenario of ['newest_missing_from_www', 'canonical_redirect', 'canonical_redirect_wrong_owner', 'works_forbidden', 'wrong_owner', 'auth_required', 'owner_logged_out', 'timeout_recovers', 'invalid_json_recovers', 'two_timeouts', 'captcha_no_retry', 'connection_closed_recovers', 'two_closed_connections']) {
  test(`creator works: ${scenario}`, async () => {
    const browser = await playwright.chromium.launch({
      executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--no-proxy-server'],
    });
    const context = await browser.newContext();
    const works = [{item_id_plain: '7697784013708921082', anchor_user_id: '123', media_type: 4,
      title: '我在评论区接入了gpt', create_time: '发布于2026年10月18日 07:33'}];
    let navigationCount = 0, posts = 0;
    const workResponses = [];
    context.on('response', response => {
      if (new URL(response.url()).pathname.startsWith('/aweme/v1/creator/item/list')) workResponses.push(response.status());
    });
    await context.route('**/*', route => {
      if (route.request().method() === 'POST') posts++;
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/creator-micro/interactive/comment') {
        navigationCount++;
        if (scenario === 'two_closed_connections' || scenario === 'connection_closed_recovers' && navigationCount === 1) return route.abort('connectionclosed');
        const skipWorks = ['owner_logged_out', 'two_timeouts'].includes(scenario) || ['timeout_recovers', 'captcha_no_retry'].includes(scenario) && navigationCount === 1;
        return route.fulfill({contentType: 'text/html', body: skipWorks ? '<script>fetch("/web/api/media/user/info/")</script>' : scenario === 'auth_required'
          ? '<meta charset="utf-8"><h1>扫码登录</h1><script>history.replaceState(null,"","/login")</script>'
          : scenario.startsWith('canonical_redirect')
            ? '<script>fetch("/web/api/media/user/info/");fetch("/aweme/v1/creator/item/list",{redirect:"manual"}).then(()=>fetch("/aweme/v1/creator/item/list/"))</script>'
            : '<script>fetch("/web/api/media/user/info/");fetch("/aweme/v1/creator/item/list/")</script>'});
      }
      if (pathname === '/web/api/media/user/info/') return route.fulfill({json: scenario === 'owner_logged_out'
        ? {status_code: 8, status_msg:'用户未登录'}
        : {user: {uid: scenario.endsWith('wrong_owner') ? '999' : '123'}}});
      if (pathname === '/aweme/v1/creator/item/list') {
        // Manual redirects are opaque in Chromium; expose the intermediate event deterministically.
        context.emit('response', {url: () => route.request().url(), request: () => route.request(), status: () => 301, ok: () => false});
        return route.fulfill({status: 301,
          headers: {location: 'https://creator.douyin.com/aweme/v1/creator/item/list/'}, body: ''});
      }
      if (pathname === '/aweme/v1/creator/item/list/' && scenario === 'invalid_json_recovers' && navigationCount === 1) return route.fulfill({contentType: 'application/json', body: ''});
      if (pathname === '/aweme/v1/creator/item/list/') return route.fulfill({status: scenario === 'works_forbidden' ? 403 : 200,
        json: {status_code: 0, item_info_list: works}});
      return route.abort();
    });
    try {
      const page = await context.newPage();
      const retryScenario = ['owner_logged_out', 'timeout_recovers', 'invalid_json_recovers', 'two_timeouts', 'captcha_no_retry'].includes(scenario);
      const boundedCapture = (ctx, predicate, action, timeout) => captureJson(ctx, predicate, action, retryScenario ? 5000 : timeout);
      const pending = readCreatorWorks({page, context, config: {owner: {uid: '123'}}, verificationVisible: async () => scenario === 'captcha_no_retry'}, boundedCapture);
      if (['newest_missing_from_www', 'canonical_redirect', 'timeout_recovers', 'invalid_json_recovers', 'connection_closed_recovers'].includes(scenario)) {
        const result = await pending;
        assert.deepEqual(result, works);
        assert.equal(result[0].item_id_plain, '7697784013708921082');
      } else if (['auth_required','owner_logged_out'].includes(scenario)) await assert.rejects(pending, {code: 'AUTH_REQUIRED'});
      else if (scenario === 'works_forbidden') await assert.rejects(pending, /HTTP 403/u);
      else if (scenario === 'two_timeouts') await assert.rejects(pending, error => error.name === 'TimeoutError');
      else if (scenario === 'two_closed_connections') await assert.rejects(pending, /ERR_CONNECTION_CLOSED/u);
      else if (scenario === 'captcha_no_retry') await assert.rejects(pending, /人工验证/u);
      else await assert.rejects(pending, /登录账号与授权账号不一致/u);
      assert.equal(navigationCount, ['timeout_recovers', 'invalid_json_recovers', 'two_timeouts', 'connection_closed_recovers', 'two_closed_connections'].includes(scenario) ? 2 : 1);
      assert.equal(posts, 0);
      if (scenario.startsWith('canonical_redirect')) assert.deepEqual(workResponses, [301, 200]);
    } finally { await browser.close(); }
  });
}

for (const scenario of ['mapped', 'author_badge_first', 'page_later', 'page_repeated_zero', 'page_unrelated', 'page_wrong_video', 'page_stalled', 'page_empty_end', 'page_invalid_type', 'image_placeholder', 'image_sticker', 'image_empty_sticker', 'text_with_sticker', 'text_without_sticker', 'text_wrong_suffix', 'other_reply', 'author_reply', 'incomplete_replies', 'wrong_reply_parent', 'wrong_reply_video', 'duplicate_replies', 'missing_replies', 'fill_redraw', 'empty_control', 'wrong_control', 'wrong_cid', 'wrong_video', 'wrong_uid', 'wrong_time', 'image_without_image', 'wrong_fiber_id', 'wrong_fiber_uid',
  'image_changed_asset', 'apology_verified', 'apology_wrong_original', 'apology_other_author', 'apology_already_done', 'request_wrong_video', 'request_wrong_parent', 'request_multiple_parents', 'request_json_array', 'request_wrong_text', 'response_wrong_owner', 'response_wrong_parent', 'response_wrong_video', 'response_wrong_wrapper', 'response_multiple', 'response_rejected', 'response_wrong_text', 'response_empty']) {
  test(`modern creator reply: ${scenario}`, async () => {
    const browser = await playwright.chromium.launch({executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--no-proxy-server']});
    const context = await browser.newContext();
    const item = {video_id: '777', video_title: '像素 宠物', video_created_at: 1792210893, comment_id: '123',
      content: scenario.startsWith('image_') ? '' : '阈值上升了', user_name: '测试用户', comment_created_at: 1792251968,
      comment_user_id: '456', text: '谢谢留言'};
    const native = {cid: scenario === 'wrong_cid' ? '124' : '123', aweme_id: scenario === 'wrong_video' ? '778' : '777',
      user: {uid: scenario === 'wrong_uid' ? '457' : '456', nickname: item.user_name},
      create_time: scenario === 'wrong_time' ? 1 : item.comment_created_at, level: 1, reply_comment_total: 0,
      text: scenario.startsWith('image_') ? '[图片表情]' : item.content, image_list: scenario === 'image_placeholder' ? [{uri: 'fixture-image'}] : []};
    if (['image_placeholder','image_changed_asset'].includes(scenario)) {
      native.image_list = [{uri:'fixture-image'}];
      item.image_used = true;
      item.image_key = require('../comment-images.cjs').nativeImage(native).key;
      if (scenario === 'image_changed_asset') native.image_list[0].uri = 'different-image';
    }
    if (scenario === 'image_sticker') { native.image_list = null; native.sticker = {id_str: '7203622258001202444', static_url: {uri: 'fixture-sticker'}}; }
    if (scenario === 'image_empty_sticker') { native.image_list = null; native.sticker = {id_str: '', static_url: {uri: ''}}; }
    if (scenario.startsWith('text_')) {
      native.text = (scenario === 'text_wrong_suffix' ? '不同内容' : item.content) + '[图片表情]';
      if (scenario !== 'text_without_sticker') native.sticker = {id_str: '7203622258001202444', static_url: {uri: 'fixture-sticker'}};
    }
    if (['other_reply', 'author_reply', 'incomplete_replies', 'wrong_reply_parent', 'wrong_reply_video', 'duplicate_replies', 'missing_replies'].includes(scenario)) {
      native.reply_comment_total = ['incomplete_replies', 'duplicate_replies'].includes(scenario) ? 2 : 1;
      if (scenario !== 'missing_replies') item.existing_replies = [{cid: '234', reply_id: scenario === 'wrong_reply_parent' ? '124' : '123',
        aweme_id: scenario === 'wrong_reply_video' ? '778' : '777', user: {uid: scenario === 'author_reply' ? '9999' : '789'}}];
      if (scenario === 'duplicate_replies') item.existing_replies.push(item.existing_replies[0]);
    }
    const props = {id: scenario === 'wrong_fiber_id' ? '124' : '123', uid: scenario === 'wrong_fiber_uid' ? '457' : '456',
      levelOneCid: '123', content: native.text, username: item.user_name};
    let posts = 0, submitting = 0, gets = 0;
    const paged = scenario.startsWith('page_');
    let supplement=null;
    if(scenario.startsWith('apology_')){
      item.text='抱歉，刚才回偏啦。收到三个赞，也回你一个！';
      item.existing_replies=[{cid:'4567',aweme_id:'777',reply_id:'123',user:{uid:scenario==='apology_other_author'?'8888':'9999'},text:OLD_TOPIC_REPLY}];
      if(scenario==='apology_already_done')item.existing_replies.push({...item.existing_replies[0],cid:'5678',text:'先前的补答'});
      native.reply_comment_total=item.existing_replies.length;
      supplement={reply_id:scenario==='apology_wrong_original'?'4568':'4567',native_parent_comment_id:'123',reply_count:native.reply_comment_total,text:OLD_TOPIC_REPLY};
    }
    const successful = ['mapped', 'apology_verified', 'author_badge_first', 'page_later', 'page_repeated_zero', 'page_unrelated', 'image_placeholder', 'image_sticker', 'text_with_sticker', 'other_reply', 'fill_redraw'].includes(scenario);
    const endpoint = '/aweme/janus/creator/comment/aweme/v1/web/comment/multi_publish/';
    const parents = scenario === 'request_multiple_parents' ? '123,124' : scenario === 'request_json_array' ? '["123"]' : scenario === 'request_wrong_parent' ? '124' : '123';
    await context.route('**/*', route => {
      if (route.request().method() === 'POST') posts++;
      else gets++;
      const path = new URL(route.request().url()).pathname;
      if (path === '/creator-micro/interactive/comment') return route.fulfill({contentType: 'text/html', body: `<!doctype html><meta charset="utf-8">
        <div><p>像素 宠物</p><p>发布于2026年10月17日 12:21</p></div><div class="container-sXKyMs"><div class="username-aLgaNB">测试用户</div>
        <div onclick="document.querySelector('[contenteditable]').hidden=false">回复</div><div contenteditable="true" class="input-d24X73" hidden oninput="sync(this)"></div><button onclick="send()">发送</button></div>
        <script>history.replaceState(null,'','/creator-micro/interactive/comment');document.querySelector('.container-sXKyMs').__reactFiber$fixture={memoizedProps:${JSON.stringify(props)}};
        let value='';function bind(editor){editor.__reactFiber$fixture={memoizedProps:{},return:{memoizedProps:{html:'',onChange:()=>{}}}}}bind(document.querySelector('[contenteditable]'));
        function sync(editor){value=editor.innerText;editor.__reactFiber$fixture.return.memoizedProps.html=${scenario === 'empty_control' ? "''" : scenario === 'wrong_control' ? "'错误状态'" : 'editor.innerHTML'};
          if(${JSON.stringify(scenario === 'fill_redraw')}){const row=editor.closest('.container-sXKyMs'),next=row.cloneNode(true);next.removeAttribute('data-auto-reply-comment');
            next.__reactFiber$fixture=row.__reactFiber$fixture;next.querySelector('[contenteditable]').__reactFiber$fixture=editor.__reactFiber$fixture;row.replaceWith(next)}}
        function send(){fetch(${JSON.stringify(endpoint)},{method:'POST',body:new URLSearchParams({aweme_id:${JSON.stringify(scenario === 'request_wrong_video' ? '778' : '777')},
          text:${scenario === 'request_wrong_text' ? "'错误正文'" : 'value'},reply_to_comment_ids:${JSON.stringify(parents)},channel_id:618})})}
        if(${paged}){document.body.insertAdjacentHTML('beforeend','<div style="height:3000px"></div>');let requested=false;
          window.addEventListener('scroll',async()=>{if(requested)return;requested=true;
            if(${scenario==='page_repeated_zero'})await fetch('/web/api/third_party/aweme/api/comment/read/aweme/v1/web/comment/list/select/?aweme_id=777&cursor=0');
            if(${scenario==='page_unrelated'})await fetch('/web/api/third_party/aweme/api/comment/read/aweme/v1/web/comment/list/select/?aweme_id=778&cursor=10');
            await fetch('/web/api/third_party/aweme/api/comment/read/aweme/v1/web/comment/list/select/?aweme_id=777&cursor=10');});}
        if(${scenario==='author_badge_first'}){const first=document.createElement('div');first.className='container-sXKyMs';first.innerHTML='<div>奇点未眠<span>作者</span></div>';document.body.prepend(first);}
        fetch('/web/api/media/user/info/');fetch('/web/api/third_party/aweme/api/comment/read/aweme/v1/web/comment/list/select/')</script>`});
      if (path === '/web/api/media/user/info/') return route.fulfill({json: {user: {uid: '9999'}}});
      if (path === '/web/api/third_party/aweme/api/comment/read/aweme/v1/web/comment/list/select/') {
        const cursor=Number(new URL(route.request().url()).searchParams.get('cursor'));
        return route.fulfill({json:paged ? {status_code:0,comments:cursor>0&&scenario==='page_empty_end'?null:cursor>0&&scenario==='page_invalid_type'?{}:[cursor===0?{...native,cid:'124'}:scenario==='page_wrong_video'?{...native,aweme_id:'778'}:native],cursor:cursor===0||scenario==='page_stalled'?10:20,has_more:cursor===0||scenario==='page_stalled'?1:0} : {status_code:0,comments:scenario==='author_badge_first'?[{...native,cid:'111',user:{uid:'9999',nickname:'奇点未眠'}},native]:[native]}});
      }
      if (path === endpoint) {
        if (scenario === 'response_empty') return route.fulfill({contentType: 'application/json', body: ''});
        const comment = {cid: '999', aweme_id: scenario === 'response_wrong_video' ? '778' : '777',
          reply_id: scenario === 'response_wrong_parent' ? '124' : '123', reply_to_reply_id: '0',
          user: {uid: scenario === 'response_wrong_owner' ? 'other' : '9999'}, text: scenario === 'response_wrong_text' ? '错误正文' : item.text};
        const wrapper = {reply_to_comment_id: scenario === 'response_wrong_wrapper' ? '124' : '123', code: scenario === 'response_rejected' ? 1 : 0, comment};
        return route.fulfill({json: {status_code: 0, comments: scenario === 'response_multiple' ? [wrapper, wrapper] : [wrapper]}});
      }
      return route.abort();
    });
    try {
      const page = await context.newPage();
      const boundedCapture = (ctx, predicate, action, timeout) => captureJson(ctx, predicate, action, timeout === 20000 ? 300 : timeout);
      const pending = sendCreatorReply({page, context, config: {owner: {uid: '9999'}}, verificationVisible: async () => false}, item, boundedCapture, async () => { submitting++; }, supplement);
      if (successful) {
        const result = await pending;
        assert.equal(result.status, 'submitted'); assert.equal(result.reply_id, '999');
        assert.equal(result.parent_comment_id, '123'); assert.equal(result.text, item.text);
      } else await assert.rejects(pending, scenario==='page_empty_end'?/无法唯一映射/:scenario==='page_invalid_type'?/翻页没有推进/:undefined);
      const sent = successful || scenario.startsWith('request_') || scenario.startsWith('response_');
      assert.equal(posts, sent ? 1 : 0); assert.equal(submitting, posts);
      assert.equal(gets, 3 + (paged ? 1 : 0) + (['page_repeated_zero','page_unrelated'].includes(scenario) ? 1 : 0));
    } finally { await browser.close(); }
  });
}

test('work picker supports both legacy semi-sidesheet-body and modern creator sidesheet-body without clicking a covered button', async () => {
  for (const bodyClass of ['douyin-creator-interactive-sidesheet-body', 'semi-sidesheet-body']) {
    const browser = await playwright.chromium.launch({executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true, args: ['--no-proxy-server']});
    const context = await browser.newContext();
    let pickerClicks = 0;
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/creator-micro/interactive/comment') {
        return route.fulfill({contentType: 'text/html', body: `<!doctype html><meta charset="utf-8"><body>
          <button onclick="openSheet()">选择作品</button>
          <div class="semi-portal" style="display:none;position:fixed;inset:0;z-index:99">
            <div class="semi-sidesheet-header" style="height:100px">选择作品</div>
            <div class="${bodyClass}" style="display:none;height:120px;overflow:auto">
              <div style="height:260px">第一页</div>
            </div>
          </div>
          <script>
            function openSheet(){
              document.querySelector('.semi-portal').style.display='block';
              setTimeout(()=>{
                const body=document.querySelector('.${bodyClass}');
                body.style.display='block';
                body.onscroll=()=>{if(!body.dataset.more){body.dataset.more='1';fetch('/aweme/v1/creator/item/list/?cursor=20');}};
              }, 300);
            }
            fetch('/web/api/media/user/info/');
            fetch('/aweme/v1/creator/item/list/');
          </script></body>`});
      }
      if (url.pathname === '/web/api/media/user/info/') return route.fulfill({json: {user: {uid: '123'}}});
      if (url.pathname === '/aweme/v1/creator/item/list/') {
        const cursor = url.searchParams.get('cursor');
        if (!cursor) {
          return route.fulfill({json: {status_code: 0, has_more: 1, cursor: '20', total_count: 2, item_info_list: [
            {item_id_plain: '101', anchor_user_id: '123', media_type: 4, title: '一', create_time: '发布于2026年11月28日 10:00'},
          ]}});
        }
        return route.fulfill({json: {status_code: 0, has_more: 0, cursor: '40', total_count: 2, item_info_list: [
          {item_id_plain: '102', anchor_user_id: '123', media_type: 4, title: '二', create_time: '发布于2026年11月27日 10:00'},
        ]}});
      }
      return route.abort();
    });
    try {
      const page = await context.newPage();
      await page.exposeFunction('recordPickerClick', () => { pickerClicks++; });
      await page.addInitScript(() => {
        document.addEventListener('click', event => { if (event.target.tagName === 'BUTTON') window.recordPickerClick(); }, true);
      });
      const works = await readCreatorWorks({page, context, config: {owner: {uid: '123'}, all_published_videos: true}, verificationVisible: async () => false}, captureJson);
      assert.deepEqual(works.map(w => w.item_id_plain), ['101', '102']);
      assert.equal(pickerClicks, 1);
    } finally { await browser.close(); }
  }
});
