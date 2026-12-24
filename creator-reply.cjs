const {DEFAULT_REPLY, OLD_TOPIC_REPLY, isStockNonAnswer} = require('./reply-policy.cjs');
const normalize = value => String(value || '').replace(/\s+/gu, ' ').trim();

function publishedAt(seconds) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(Number(seconds) * 1000)).map(part => [part.type, part.value]));
  return `发布于${parts.year}年${parts.month}月${parts.day}日 ${parts.hour}:${parts.minute}`;
}

const matchesPath = pathname => response => {
  const url = new URL(response.url());
  if (response.request().method() === 'GET' && [301, 302, 303, 307, 308].includes(response.status())) return false;
  return url.hostname === 'creator.douyin.com' && url.pathname.replace(/\/$/u, '') === pathname.replace(/\/$/u, '');
};
const COMMENT_LIST = '/aweme/v1/creator/comment/list/';
const NEW_COMMENT_LIST = '/web/api/third_party/aweme/api/comment/read/aweme/v1/web/comment/list/select/';
const SIDESHEET_BODY = '.douyin-creator-interactive-sidesheet-body, .semi-sidesheet-body';
const MODERN_COMMENT_ROW = 'div[data-comment-id], div.container-sXKyMs';
const ANY_COMMENT_ROW = 'div[data-comment-id], div.container-sXKyMs, li[class*="cmt-li-"]';
const matchesComments = response => response.request().method() === 'GET'
  && (matchesPath(COMMENT_LIST)(response) || matchesPath(NEW_COMMENT_LIST)(response));

async function readCreatorPageOnce(session, captureJson, pathname) {
  const {page, context} = session;
  session._firstWorksPage = null;
  session._worksPages = new Map();
  let worksListener;
  if (pathname === COMMENT_LIST || pathname === '/aweme/v1/creator/item/list/') {
    // Passively capture all works pages loaded during navigation (including auto-prefetched second pages).
    worksListener = response => {
      if (response.request().method() !== 'GET' || !matchesPath('/aweme/v1/creator/item/list/')(response)) return;
      const reqCursor = new URL(response.url()).searchParams.get('cursor') || '';
      response.json().then(body => {
        if (body?.status_code === 0 && Array.isArray(body.item_info_list)) {
          session._worksPages.set(reqCursor, body);
          if (!reqCursor || reqCursor === '0') session._firstWorksPage = body;
        }
      }).catch(() => {});
    };
    context.on('response', worksListener);
  }
  // Both listeners must be installed before navigation; read each original body immediately.
  const ownerPending = captureJson(context, matchesPath('/web/api/media/user/info/'), async () => {}, 60000)
    .then(data => ({data}), error => ({error}));
  let reading = true;
  const loginRequired = (async () => {
    while (reading) {
      if (new URL(page.url()).pathname !== '/creator-micro/interactive/comment'
        && await page.getByText(/扫码登录|密码登录/u).first().isVisible()) {
        const error = new Error('创作者中心登录已过期，请重新扫码登录。');
        error.code = 'AUTH_REQUIRED';
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return null;
  })();
  let data;
  const pageData = captureJson(context, pathname === COMMENT_LIST ? matchesComments : matchesPath(pathname),
    () => page.goto('https://creator.douyin.com/creator-micro/interactive/comment', {waitUntil: 'commit', timeout: 45000}), 60000);
  try {
    data = await Promise.race([
      pageData,
      ownerPending.then(({error}) => {
        if (error?.code === 'AUTH_REQUIRED') throw error;
        return pageData;
      }),
      loginRequired,
    ]);
  } finally {
    reading = false;
    if (worksListener) context.off('response', worksListener);
  }
  const owner = await ownerPending;
  if (owner.error) throw owner.error;
  if (String(owner.data.user?.uid) !== String(session.config.owner.uid)) throw new Error('创作者中心登录账号与授权账号不一致。');
  return data;
}

async function readCreatorPage(session, captureJson, pathname) {
  for (let attempt = 0; ; attempt++) {
    try { return await readCreatorPageOnce(session, captureJson, pathname); }
    catch (error) {
      if ((error.name !== 'TimeoutError' && !['INVALID_JSON_RESPONSE', 'TRANSIENT_NETWORK_ERROR'].includes(error.code)) || attempt === 1 || session.page.isClosed()) throw error;
      if (await session.verificationVisible()) throw new Error('页面要求人工验证，已停止读取。');
      if (error.code === 'TRANSIENT_NETWORK_ERROR') await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
}

async function openWorkPicker(page, requirePane = true) {
  const pane = page.locator(SIDESHEET_BODY).first();
  if (await pane.isVisible()) return pane;
  const picker = page.getByRole('button', {name: '选择作品', exact: true});
  const clickPicker = () => picker.click({timeout: 45000}).catch(error => {
    // If the sidesheet overlay already covers the button, do not fail the click; wait for the pane instead.
    if (/intercepts pointer events/u.test(error.message)) return;
    throw error;
  });
  await clickPicker();
  if (!requirePane) return pane;
  try { await pane.waitFor({state: 'visible', timeout: 6000}); }
  catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    if (!await pane.isVisible()) await clickPicker();
    await pane.waitFor({state: 'visible', timeout: 15000});
  }
  return pane;
}

async function paginateCreatorWorks(session, captureJson, initialData, stopWhen = null) {
  let data = initialData;
  if (!Array.isArray(data?.item_info_list)) throw new Error('创作者中心未返回有效的本人作品列表。');
  if (!session.config.all_published_videos) return data.item_info_list;
  const works=new Map(),drawerIds=new Set(),seen=new Set(),total=Number(data.total_count??data.total);
  const collect=(items,trackDrawer=true)=>{for(const item of items){if(String(item.anchor_user_id)!==String(session.config.owner.uid)||!/^\d+$/u.test(String(item.item_id_plain)))throw new Error('作品翻页归属无效。');const id=String(item.item_id_plain);works.set(id,item);if(trackDrawer)drawerIds.add(id);}};
  collect(data.item_info_list,false);
  let pane;
  const prefetched = new Map();
  if (session._worksPages instanceof Map) {
    for (const [reqCursor, body] of session._worksPages.entries()) {
      if (reqCursor && reqCursor !== '0' && Array.isArray(body?.item_info_list)) prefetched.set(reqCursor, body);
    }
  }
  let pickerData = null, resolvePicker;
  const pickerReady = new Promise(resolve => { resolvePicker = resolve; });
  const onResponse = async response => {
    if (!matchesPath('/aweme/v1/creator/item/list/')(response)) return;
    const c = new URL(response.url()).searchParams.get('cursor') || '';
    const body = await response.json().catch(() => null);
    if (!Array.isArray(body?.item_info_list)) return;
    if (!c || c === '0') { pickerData = body; resolvePicker(body); }
    else prefetched.set(c, body);
  };
  const scrollOnce = async targetPane => {
    if (!await targetPane.isVisible().catch(() => false)) targetPane = await openWorkPicker(session.page, true);
    await targetPane.evaluate(el => {
      let hit = false;
      for (const node of el.querySelectorAll('*')) {
        if (node.scrollHeight > node.clientHeight + 2 && /(auto|scroll)/.test(getComputedStyle(node).overflowY)) {
          const maxTop = node.scrollHeight - node.clientHeight;
          if (node.scrollTop >= maxTop - 5 && maxTop > 40) {
            node.scrollTop = Math.max(0, maxTop - 180);
            node.dispatchEvent(new Event('scroll', {bubbles: false}));
          }
          requestAnimationFrame(() => {
            node.scrollTop = node.scrollHeight;
            node.dispatchEvent(new Event('scroll', {bubbles: false}));
          });
          hit = true;
        }
      }
      if (!hit) {
        el.scrollTop = el.scrollHeight;
        el.dispatchEvent(new Event('scroll', {bubbles: false}));
      }
    }).catch(() => {});
    return targetPane;
  };
  if (Number(data.has_more) > 0) {
    session.context.on('response', onResponse);
    try {
      pane = await openWorkPicker(session.page, true);
      const isModern = await pane.evaluate(el => el.classList.contains('douyin-creator-interactive-sidesheet-body')).catch(() => false);
      const pickerWaitMs = isModern ? (prefetched.size ? 500 : 6000) : 300;
      if (!pickerData) await Promise.race([pickerReady, new Promise(resolve => setTimeout(resolve, pickerWaitMs))]);
      if (pickerData) {
        data = pickerData;
        collect(data.item_info_list, true);
      } else {
        for (const id of works.keys()) drawerIds.add(id);
      }
      let matched = false;
      if (stopWhen) {
        if (await stopWhen()) matched = true;
        else if (isModern) {
          await new Promise(resolve => setTimeout(resolve, 400));
          if (await stopWhen()) matched = true;
        }
      }
      while(!matched && Number(data.has_more)>0){
        const cursor=String(data.cursor);if(!/^\d+$/u.test(cursor)||seen.has(cursor))throw new Error('作品翻页游标无效。');seen.add(cursor);
        let next = prefetched.get(cursor);
        if (next) {
          prefetched.delete(cursor);
        } else {
          let stopped = false;
          const nudge = async () => {
            while (!stopped) {
              pane = await scrollOnce(pane);
              await new Promise(resolve => setTimeout(resolve, 1200));
            }
          };
          try {
            next = await captureJson(session.context,
              r => matchesPath('/aweme/v1/creator/item/list/')(r) && new URL(r.url()).searchParams.get('cursor') === cursor,
              () => { nudge().catch(() => {}); return Promise.resolve(); });
          } finally {
            stopped = true;
          }
        }
        if(!Array.isArray(next.item_info_list)||Number(next.has_more)>0&&String(next.cursor)===cursor)throw new Error('作品翻页未推进。');
        const previous=drawerIds.size;collect(next.item_info_list,true);if(Number(next.has_more)>0&&drawerIds.size===previous)throw new Error('作品翻页没有新作品。');
        data=next;
        if (stopWhen) {
          await new Promise(resolve => setTimeout(resolve, 300));
          if (await stopWhen()) matched = true;
        }
      }
    } finally {
      session.context.off('response', onResponse);
    }
  }
  // A filtered/unavailable work can remain in total_count; keep its absence explicit without blocking verified works.
  session.workListCoverage={reported_total:Number.isFinite(total)?total:null,returned:works.size,
    complete:!Number.isFinite(total)||total===works.size};
  return [...works.values()];
}

async function readCreatorWorks(session, captureJson) {
  const data = await readCreatorPage(session, captureJson, '/aweme/v1/creator/item/list/');
  return paginateCreatorWorks(session, captureJson, data);
}

async function sendPublicReply(session, item, captureJson, beforeSubmit = async () => {}) {
  const {page, context} = session;
  const worker = require('./auto-reply.cjs');
  const video = {id: item.video_id, title: item.video_title, url: `https://www.douyin.com/video/${item.video_id}`};
  const alreadyOnVideo = page.url().includes(`/video/${item.video_id}`)
    && await session.row(item.comment_id).count().catch(() => 0) === 1;
  let comments;
  if (alreadyOnVideo && Array.isArray(session._publicFallbackComments) && session._publicFallbackVideo === item.video_id) {
    comments = session._publicFallbackComments;
  } else {
    comments = await worker.BrowserSession.prototype.comments.call(session, video, [item.comment_id], {limit: Infinity});
    session._publicFallbackVideo = item.video_id;
    session._publicFallbackComments = comments;
    session._publicFallbackAt = Date.now();
  }
  const comment = comments.find(c => String(c.cid) === item.comment_id
    && String(c.aweme_id) === item.video_id
    && String(c.user?.uid) === item.comment_user_id);
  if (!comment) throw new Error('主站视频页未找到匹配的评论，未发送。');
  if (worker.authorReplied(comment, session.config.owner.uid)) throw new Error('该评论已有作者回复，未发送。');
  if (Number(comment.reply_comment_total || 0) > 0) {
    const existing = await worker.BrowserSession.prototype.replies.call(session, comment);
    if (existing.some(r => String(r.user?.uid) === String(session.config.owner.uid))) {
      throw new Error('该评论已有作者回复，未发送。');
    }
  }
  const row = session.row(item.comment_id);
  await row.waitFor({state: 'visible', timeout: 15000});
  await row.scrollIntoViewIfNeeded();
  const replyBtn = row.locator('.comment-item-stats-container').first().getByText('回复', {exact: true});
  if (await replyBtn.count()) await replyBtn.first().click();
  else await row.getByText('回复', {exact: true}).first().click();
  const editor = row.locator('.public-DraftEditor-content[contenteditable="true"]').first();
  await editor.waitFor({state: 'visible', timeout: 10000});
  await editor.click();
  await editor.press('ControlOrMeta+A');
  await editor.press('Backspace');
  await page.keyboard.insertText(item.text);
  const actual = await editor.evaluate(el => {
    const key = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
    let fiber = key && el[key];
    for (let i = 0; fiber && i < 30; i++, fiber = fiber.return) {
      const st = fiber.memoizedProps?.editorState;
      if (st?.getCurrentContent) return st.getCurrentContent().getPlainText();
    }
    return el.innerText || '';
  });
  if (actual.replace(/\r\n/gu, '\n').trim() !== item.text.replace(/\r\n/gu, '\n').trim()) {
    throw new Error('主站评论输入框内容核对不一致，未发送。');
  }
  let matchedRequest = false;
  await beforeSubmit();
  const result = await captureJson(context, response => {
    if (response.request().method() !== 'POST') return false;
    const url = new URL(response.url());
    if (url.pathname.replace(/\/$/u, '') !== '/aweme/v1/web/comment/publish') return false;
    const post = response.request().postData() || '';
    const params = new URLSearchParams(post);
    const ok = params.get('aweme_id') === item.video_id
      && params.get('reply_id') === item.comment_id
      && params.get('text') === item.text;
    if (ok) matchedRequest = true;
    return ok;
  }, () => editor.press('Enter'), 20000);
  const published = result?.comment || result?.data?.comment;
  const mismatch = [];
  if (!matchedRequest) mismatch.push('request');
  if (Number(result?.status_code) !== 0) mismatch.push(`status=${result?.status_code}`);
  if (!published || !/^\d+$/u.test(String(published.cid || ''))) mismatch.push('cid');
  if (published?.aweme_id !== undefined && String(published.aweme_id) !== item.video_id) mismatch.push('aweme_id');
  if (published?.reply_id !== undefined && String(published.reply_id) !== item.comment_id) mismatch.push('reply_id');
  if (published?.user?.uid !== undefined && String(published.user.uid) !== String(session.config.owner.uid)) mismatch.push('uid');
  if (published?.text !== undefined && published.text !== item.text) mismatch.push('text');
  if (mismatch.length) {
    throw new Error(`主站原始发送返回未通过确认（${mismatch.join(',')}），不自动重发。`);
  }
  return {
    status: 'submitted', reply_id: String(published.cid), parent_comment_id: item.comment_id,
    video_id: item.video_id, text: published.text || item.text, acknowledged: true, verified: false,
    route: 'douyin_public_fallback_ui', submitted_at: new Date().toISOString(),
  };
}

async function sendCreatorReply(session, item, captureJson, beforeSubmit = async () => {}, reanswerOf = null) {
  const {page, context} = session;
  if (isStockNonAnswer(item.text)) throw new Error('空泛保留回复不得发布。');
  const topicCorrection = reanswerOf?.text === OLD_TOPIC_REPLY;
  if (reanswerOf !== null && (typeof reanswerOf !== 'object'
    || typeof reanswerOf.reply_id !== 'string' || !reanswerOf.reply_id.trim()
    || (reanswerOf.text !== DEFAULT_REPLY && !topicCorrection)
    || (topicCorrection && !/抱歉|对不起|不好意思/u.test(item.text))
    || typeof reanswerOf.native_parent_comment_id !== 'string' || !reanswerOf.native_parent_comment_id.trim()
    || !Number.isInteger(reanswerOf.reply_count) || reanswerOf.reply_count <= 0)) {
    throw new Error('定向补答授权不完整或原回复不是指定保留文案。');
  }
  if (![item.video_id, item.comment_id, item.comment_user_id].every(value => /^\d+$/.test(String(value)))
    || String(item.comment_user_id) === String(session.config.owner.uid)
    || !(Number(item.comment_created_at) > 0) || !(Number(item.video_created_at) > 0) || !normalize(item.video_title)) {
    throw new Error('创作者回复缺少准确的作品或评论归属数据。');
  }
  if (reanswerOf === null && item.comment_id !== '0'
    && session._publicFallbackVideo === item.video_id
    && Date.now() - (session._publicFallbackAt || 0) < 180000
    && typeof session.readPageJson === 'function') {
    return sendPublicReply(session, item, captureJson, beforeSubmit);
  }
  let data = await readCreatorPage(session, captureJson, COMMENT_LIST);
  const first = data.comment_info_list?.[0] || data.comments?.[0];
  // Author badges can join the nickname text inside one element.
  if (first) await page.locator(ANY_COMMENT_ROW).first().waitFor({state: 'visible', timeout: 30000});

  const title = normalize(item.video_title), date = publishedAt(item.video_created_at);
  const markWork = async sidebar => page.getByText(title, {exact: true}).evaluateAll((elements, args) => {
    document.querySelectorAll('[data-auto-reply-work]').forEach(el => el.removeAttribute('data-auto-reply-work'));
    const cards = new Set();
    for (const el of elements) {
      if (!el.getClientRects().length) continue;
      for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
        const text = (node.innerText || '').replace(/\s+/gu, ' ').replace(/发布于 /gu, '发布于').trim();
        if (text.includes(args.date) && text.length < args.title.length + 200) {
          if (!args.sidebar || node.closest('[role="dialog"], [class*="drawer"], [class*="Drawer"], [class*="sidesheet"]')) cards.add(node);
          break;
        }
      }
    }
    if (cards.size === 1) [...cards][0].setAttribute('data-auto-reply-work', 'target');
    return cards.size;
  }, {title, date, sidebar});
  if (await markWork(false) !== 1) {
    // Open work picker inside paginateCreatorWorks so its initial refresh request is captured before pagination.
    if (session.config.all_published_videos) {
      if (session._firstWorksPage) await paginateCreatorWorks(session, captureJson, session._firstWorksPage, async () => await markWork(true) === 1);
      else await readCreatorWorks(session, captureJson);
    }
    await openWorkPicker(page, false);
    await page.getByText(title, {exact: true}).last().waitFor({state: 'visible', timeout: 15000});
    if (await markWork(true) !== 1) throw new Error('无法按完整标题和发布时间唯一确认创作者作品。');
    data = await captureJson(context, matchesComments,
      () => page.locator('[data-auto-reply-work="target"]').click());
  }
  if (data.comments === null && Number(data.has_more) === 0
    && reanswerOf === null && item.comment_id !== '0'
    && typeof session.readPageJson === 'function') {
    return sendPublicReply(session, item, captureJson, beforeSubmit);
  }
  const modern = Array.isArray(data.comments);
  const matchesSource = comment => {
    if (modern && (String(comment.cid) !== item.comment_id || String(comment.aweme_id) !== item.video_id
      || String(comment.user?.uid) !== item.comment_user_id)) return false;
    if (item.image_used && (!item.image_key || require('./comment-images.cjs').nativeImage(comment)?.key !== item.image_key)) return false;
    const hasImage = Array.isArray(comment.image_list) && comment.image_list.length > 0
      || /^\d+$/u.test(comment.sticker?.id_str) && typeof comment.sticker?.static_url?.uri === 'string' && comment.sticker.static_url.uri.trim().length > 0;
    const imagePlaceholder = modern && comment.text === `${item.content}[图片表情]` && hasImage;
    return (comment.text === item.content || imagePlaceholder)
      && Number(comment.create_time) === Number(item.comment_created_at)
      && (modern ? comment.user?.nickname : comment.user_info?.screen_name) === item.user_name;
  };
  const loaded = [...(modern ? data.comments : data.comment_info_list || [])];
  for (let pageIndex = 0; modern && !loaded.some(matchesSource) && Number(data.has_more) > 0; pageIndex++) {
    const cursor = Number(data.cursor);
    if ((!session.config.all_published_videos && pageIndex >= 100) || !Number.isSafeInteger(cursor) || cursor <= 0) throw new Error('创作者评论翻页游标无效，未发送。');
    let commentScrollStopped = false;
    const nudgeComments = async () => {
      while (!commentScrollStopped) {
        await page.locator(MODERN_COMMENT_ROW).last().scrollIntoViewIfNeeded().catch(() => {});
        await page.mouse.wheel(0, 1400).catch(() => {});
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    };
    let next;
    try {
      next = await captureJson(context, response => {
        if (!matchesComments(response)) return false;
        const url = new URL(response.url());
        return url.searchParams.get('aweme_id') === item.video_id && Number(url.searchParams.get('cursor')) === cursor;
      }, () => { nudgeComments().catch(() => {}); return Promise.resolve(); });
    } finally {
      commentScrollStopped = true;
    }
    if ((!Array.isArray(next.comments) && !(next.comments === null && Number(next.has_more) === 0))
      || Number(next.has_more) > 0 && Number(next.cursor) <= cursor) throw new Error('创作者评论翻页没有推进，未发送。');
    loaded.push(...(next.comments || []));
    data = next;
  }
  const matches = loaded.filter(matchesSource).map(comment => modern ? {...comment, comment_id: String(comment.cid), reply_count: comment.reply_comment_total,
    is_author: String(comment.user?.uid) === String(session.config.owner.uid)} : comment);
  const checkedThread = modern && Array.isArray(item.existing_replies)
    && item.existing_replies.length === Number(matches[0]?.reply_count)
    && new Set(item.existing_replies.map(reply => String(reply?.cid))).size === item.existing_replies.length
    && item.existing_replies.every(reply => /^\d+$/u.test(String(reply?.cid)) && String(reply.cid) !== item.comment_id
      && String(reply.reply_id) === item.comment_id && String(reply.aweme_id) === item.video_id
      && /^\d+$/u.test(String(reply.user?.uid)));
  const ownerReplies = checkedThread ? item.existing_replies.filter(reply => String(reply.user.uid) === String(session.config.owner.uid)) : null;
  if (topicCorrection && !(ownerReplies?.length === 1 && String(ownerReplies[0].cid) === reanswerOf.reply_id
    && ownerReplies[0].text === OLD_TOPIC_REPLY)) throw new Error('未核对到本人在这条评论下的唯一原保留回复，未补答。');
  if (matches.length !== 1 || !matches[0].comment_id || Number(matches[0].level) !== 1
    || matches[0].is_author === true || (reanswerOf === null ? Number(matches[0].reply_count) !== 0 && ownerReplies?.length !== 0
      : matches[0].comment_id !== reanswerOf.native_parent_comment_id
        || Number(matches[0].reply_count) !== reanswerOf.reply_count)) {
    throw new Error('创作者评论无法唯一映射，或已有回复，未发送。');
  }
  const native = matches[0];
  // Legacy API responses can now be rendered by the modern comment component.
  const modernLayout = modern || await page.locator(MODERN_COMMENT_ROW).first().isVisible();
  const nativeUid = modern ? item.comment_user_id : native.user_info?.user_id;
  if (modernLayout && (typeof nativeUid !== 'string' || !nativeUid)) throw new Error('评论组件缺少原生用户归属，未发送。');
  const bindRow = async () => {
    const rows = page.locator(modernLayout ? MODERN_COMMENT_ROW : 'li[class*="cmt-li-"]')
      .filter({has: page.getByText(item.user_name, {exact: true})});
    await rows.first().waitFor({state: 'visible', timeout: 15000});
    const mapped = await rows.evaluateAll((elements, target) => {
      document.querySelectorAll('[data-auto-reply-comment]').forEach(el => el.removeAttribute('data-auto-reply-comment'));
      const matches = elements.filter(el => {
        const attrId = el.getAttribute('data-comment-id');
        if (attrId && attrId !== target.id) return false;
        const key = Object.keys(el).find(name => name.startsWith('__reactFiber$'));
        let fiber = key && el[key];
        for (let i = 0; fiber && i < 12; i++, fiber = fiber.return) {
          let values = [fiber.memoizedProps];
          const seen = new Set();
          for (let depth = 0; depth <= 4; depth++) {
            const ids = new Set(), records = [], next = [];
            for (const value of values) {
              if (!value || typeof value !== 'object' || seen.has(value)) continue;
              seen.add(value);
              if (value.comment_id) {
                ids.add(String(value.comment_id));
                if (target.modern && value.user_info?.user_id !== undefined) {
                  records.push({
                    id: String(value.comment_id),
                    uid: String(value.user_info.user_id),
                    levelOneCid: String(value.comment_id),
                    username: value.user_info.screen_name,
                    content: value.text,
                  });
                }
              }
              if (target.modern && value.id && value.uid && value.levelOneCid) {
                ids.add(String(value.id)); records.push(value);
              }
              for (const [name, child] of Object.entries(value)) if (!['_owner', 'ref', 'return'].includes(name)) next.push(child);
            }
            // A different nearest comment belongs to this row; never climb to a shared list.
            if (ids.size) return ids.size === 1 && ids.has(target.id) && (!target.modern
              || records.length > 0 && records.every(record => String(record.uid) === target.uid
                && String(record.levelOneCid) === target.id && record.username === target.name && record.content === target.content));
            values = next;
          }
        }
        return false;
      });
      if (matches.length === 1) matches[0].setAttribute('data-auto-reply-comment', 'target');
      return matches.length;
    }, {id: native.comment_id, uid: nativeUid, modern: modernLayout, name: item.user_name, content: native.text});
    if (mapped !== 1) throw new Error('创作者评论 DOM 与原始评论编号无法唯一对应。');
    return page.locator('[data-auto-reply-comment="target"]');
  };
  let row = await bindRow();
  const replyTrigger = row.locator('button').filter({hasText: /^回复$/u});
  if (await replyTrigger.count() === 1) await replyTrigger.click();
  else await row.getByText('回复', {exact: true}).click();
  let editor = row.locator('[contenteditable="true"]');
  if (await editor.count() !== 1) throw new Error('创作者回复输入框不唯一。');
  await editor.waitFor({state: 'visible', timeout: 10000});
  if (item.text.includes('\n')) {
    await editor.evaluate(element => { element.style.whiteSpace = 'pre-wrap'; });
  }
  await editor.fill(item.text);
  row = await bindRow();
  editor = row.locator('[contenteditable="true"]');
  const asciiBrackets = text => text.replace(/＜/gu, '<').replace(/＞/gu, '>');
  const serializedText = asciiBrackets(item.text.replace(/[\r\n]/gu, ''));
  const matchesText = text => typeof text === 'string' && (text === item.text || asciiBrackets(text) === serializedText);
  if (await editor.count() !== 1 || !matchesText(await editor.innerText())) throw new Error('创作者回复输入内容不符。');
  if (modernLayout) {
    const controlled = await editor.evaluate((element, targetId) => {
      const key = Object.keys(element).find(name => name.startsWith('__reactFiber$'));
      let fiber = key && element[key];
      const inComposer = Boolean(element.closest('[data-comment-reply-editor="true"]'));
      let hasOnInput = false, hasOnSubmit = false, activeMatches = false;
      for (let depth = 0; fiber && depth < 12; depth++, fiber = fiber.return) {
        const props = fiber.memoizedProps;
        if (!props) continue;
        if (Object.prototype.hasOwnProperty.call(props, 'html')) return typeof props.html === 'string'
          && props.html.length > 0 && props.html === element.innerHTML && typeof props.onChange === 'function';
        if (inComposer) {
          if (typeof props.onInput === 'function') hasOnInput = true;
          if (typeof props.onSubmit === 'function') hasOnSubmit = true;
          if (props.activeReplyCommentId !== undefined && String(props.activeReplyCommentId) === targetId) activeMatches = true;
        }
      }
      return inComposer && hasOnInput && hasOnSubmit && activeMatches && element.innerText.trim().length > 0;
    }, native.comment_id);
    if (!controlled) throw new Error('新版创作者回复受控HTML为空或与输入内容不符。');
  } else {
    const textarea = row.locator('textarea');
    const controlledText = await textarea.count() === 1 ? await textarea.inputValue() : '';
    if (!controlledText || !matchesText(controlledText)) throw new Error('创作者回复受控输入状态为空或与文案不符。');
  }
  if (await session.verificationVisible()) throw new Error('页面要求人工验证，已停止发送。');
  const button = row.getByRole('button', {name: '发送', exact: true});
  if (await button.count() !== 1 || !await button.isEnabled()) throw new Error('创作者发送按钮无法确认。');
  const result = await captureJson(context, response => {
    const endpoint = modern ? '/aweme/janus/creator/comment/aweme/v1/web/comment/multi_publish/' : '/aweme/v1/creator/comment/reply/';
    if (!matchesPath(endpoint)(response) || response.request().method() !== 'POST') return false;
    let fields;
    try { fields = response.request().postDataJSON(); } catch { return false; }
    if (modern) {
      return fields?.aweme_id === item.video_id && fields.reply_to_comment_ids === native.comment_id && matchesText(fields.text);
    }
    return fields?.comment_Id === native.comment_id && matchesText(fields.text);
  }, async () => { await beforeSubmit(); await button.click(); }, 20000);
  const wrapper = modern && result.comments?.length === 1 ? result.comments[0] : null;
  const published = modern ? wrapper?.comment : result.comment_info;
  const valid = modern ? Array.isArray(result.comments) && wrapper?.code === 0 && wrapper.reply_to_comment_id === item.comment_id
    && /^\d+$/u.test(published?.cid) && published.cid !== item.comment_id && published.reply_id === item.comment_id
    && published.reply_to_reply_id === '0' && published.aweme_id === item.video_id
    && String(published.user?.uid) === String(session.config.owner.uid)
    : Boolean(published?.comment_id) && published.is_author === true && Number(published.level) === 2;
  if (result.status_code !== 0 || !valid || !matchesText(published.text)) throw new Error('创作者原始发送返回未通过确认，不自动重发。');
  return {status: 'submitted', text: published.text, ...(published.text !== item.text ? {requested_text: item.text} : {}), parent_comment_id: item.comment_id,
    submitted_at: new Date().toISOString(), reply_id: modern ? published.cid : published.comment_id, acknowledged: true, verified: false,
    route: 'creator_native_ui', native_parent_comment_id: native.comment_id};
}

module.exports = {sendCreatorReply, readCreatorWorks};
