const test = require('node:test');
const assert = require('node:assert/strict');
const {latestVideos, latestCreatorVideos, authorReplied, keyFor, fullCheckDue, validatePlan, selectReplyModel, generatePlan, generateRoutedPlan, captureJson, isReusablePlan, markPlans, BrowserSession} = require('../auto-reply.cjs');

test('routes short social replies to Luna and technical or multi-part questions to 6.1 Sol', () => {
  for (const content of ['好可爱哈哈', '[比心][比心]', '这是用什么做的？', '怎么用Python写一行代码打印你好？', '为什么天空是蓝色的？', '帮我写个简单HTML按钮']) {
    assert.equal(selectReplyModel({content}), 'gpt-6-luna');
  }
  for (const content of ['怎么实现实拍人物和像素宠物互动？遮挡怎么处理？', '请解释合成原理和工作流', '分析'.repeat(70)]) {
    assert.equal(selectReplyModel({content}), 'gpt-6.1-sol');
  }
});

test('rejects models outside the approved IDs before launching Codex', async () => {
  for (const model of ['gpt-6-astra', 'gpt-6-sol', 'gpt-6', 'another-model']) {
    await assert.rejects(generatePlan({model}, [], 'unused'), /仅允许/);
  }
  await assert.rejects(generateRoutedPlan({model:'gpt-6-luna',complex_model:'gpt-6-astra'}, [], 'unused'), /仅允许/);
});

test('Terra uses one batch for simple and technical comments and never switches model',async()=>{
  const candidates=[{video_id:'v',comment_id:'1',content:'你好'},
    {video_id:'v',comment_id:'2',content:'请解释合成原理和实现？'},
    {video_id:'v',comment_id:'3',content:'你手机号多少？'}];
  const calls=[],batches=[];
  const config={model:'gpt-6.1-terra',complex_model:'gpt-6.1-terra',reasoning_effort:'medium'};
  const plan=await generateRoutedPlan(config,candidates,require('node:path').resolve(__dirname,'../.runtime/terra-routing-tests'),async(cfg,items)=>{
    calls.push({model:cfg.model,effort:cfg.reasoning_effort,ids:items.map(x=>x.comment_id)});
    return {replies:items.map(item=>({...item,action:'reply',text:'谢谢支持',reason:''}))};
  },batches);
  assert.deepEqual(calls,[{model:'gpt-6.1-terra',effort:'medium',ids:['1','2']}]);
  assert.equal(plan.replies.length,3);assert.equal(plan.replies.find(p=>p.comment_id==='3').reason,'fallback:privacy');
  assert.deepEqual(batches.map(x=>x.model),['gpt-6.1-terra']);
  await assert.rejects(generateRoutedPlan({...config,complex_model:'gpt-6.1-sol'},candidates,'unused'),/不允许/);
  await assert.rejects(generateRoutedPlan(config,[candidates[0]],require('node:path').resolve(__dirname,'../.runtime/terra-routing-tests'),async()=>{throw Error('unavailable');}),/unavailable/);
});

test('Terra never reuses old-model drafts but reuses its own checked drafts',()=>{
  const candidate={video_id:'v',comment_id:'c',video_title:'title',content:'你好',user_name:'name'};
  const config={model:'gpt-6.1-terra'};
  const previous={...candidate,action:'reply',text:'你好',reason:''};
  assert.equal(isReusablePlan(candidate,previous,config),false);
  const [tagged]=markPlans([previous],config);assert.equal(isReusablePlan(candidate,tagged,config),true);
  assert.equal(isReusablePlan(candidate,tagged,{model:'gemini-4-hydrogen'}),false);
  const [hydrogenTagged]=markPlans([previous],{model:'gemini-4-hydrogen'});
  assert.equal(isReusablePlan(candidate,hydrogenTagged,{model:'gemini-4-hydrogen'}),true);
  assert.equal(isReusablePlan(candidate,hydrogenTagged,config),false);
  assert.equal(isReusablePlan({...candidate,content:'变了'},tagged,config),false);
  for(const text of ['这个我没看懂，能换个说法吗😂','这个问题我还没理解透，先不乱说。']) {
    assert.equal(isReusablePlan(candidate,{...tagged,text},config),false);
  }
  const sensitive={...candidate,content:'请给我用药剂量'};
  assert.equal(isReusablePlan(sensitive,{...tagged,...sensitive,text:'这方面我还不太了解，先不乱说。'},config),false);
  const medical=require('../reply-policy.cjs').cautiousReply(sensitive,'medical');
  assert.equal(isReusablePlan(sensitive,{...tagged,...medical},config),true);
  const ordinary={...candidate,video_title:'给文物查身份证',content:'涨知识了'};
  const wrongPrivacy={...tagged,...ordinary,text:'涉及个人信息，这里就不展开啦。',reason:'fallback:privacy'};
  assert.equal(isReusablePlan(ordinary,wrongPrivacy,config),false);
  const privateRequest={...ordinary,content:'你的手机号多少？'};
  assert.equal(isReusablePlan(privateRequest,{...wrongPrivacy,...privateRequest},config),true);
});

test('batches each model separately and never sends simple comments to Sol', async () => {
  const path = require('node:path');
  const candidates = [
    {video_id:'v',comment_id:'1',content:'好可爱'},
    {video_id:'v',comment_id:'2',content:'请解释合成原理？'},
    {video_id:'v',comment_id:'3',content:'[比心]'},
  ];
  const calls = [], metadata = [];
  const generator = async (config, batch) => {
    calls.push({model:config.model,effort:config.reasoning_effort,ids:batch.map(item=>item.comment_id)});
    return {replies:batch.map(item=>({...item,action:'reply',text:'谢谢支持',reason:''}))};
  };
  const plan = await generateRoutedPlan({model:'gpt-6-luna',complex_model:'gpt-6.1-sol'}, candidates,
    path.resolve(__dirname,'../.runtime/routing-tests'), generator, metadata);
  assert.equal(plan.replies.length,3);
  assert.deepEqual(calls,[{model:'gpt-6-luna',effort:'low',ids:['1','3']},{model:'gpt-6.1-sol',effort:'medium',ids:['2']}]);
  assert.deepEqual(metadata.map(item=>item.comment_count),[2,1]);
});

test('does not switch to any fallback model after a generation failure', async () => {
  const path = require('node:path');
  const calls = [];
  for(const content of ['如何排查合成报错？','你是谁？']){
    calls.length=0;
    await assert.rejects(generateRoutedPlan({model:'gpt-6-luna'}, [{video_id:'v',comment_id:'1',content}],
      path.resolve(__dirname,'../.runtime/routing-tests'), async config=>{calls.push(config.model);throw new Error('unavailable');}),/unavailable/);
    assert.deepEqual(calls,[selectReplyModel({content})]);
  }
});

const post = (id, time, extra = {}) => ({aweme_id:id, create_time:time, author:{uid:'owner'}, video:{}, ...extra});

test('selects four newest videos by date even when an old video is pinned', () => {
  const posts = [post('old',1,{is_top:1}), post('a',6), post('b',5), post('c',4), post('d',3), post('e',2)];
  assert.deepEqual(latestVideos(posts,'owner',4).map(v=>v.id),['a','b','c','d']);
});

test('never processes another account or image posts', () => {
  assert.throws(()=>latestVideos([post('a',1,{author:{uid:'someone-else'}})],'owner',4),/账号/);
  assert.deepEqual(latestVideos([post('image',9,{images:[{}]}),post('video',8)],'owner',4).map(v=>v.id),['video']);
});

test('deduplicates profile responses and rejects an empty identity response', () => {
  assert.deepEqual(latestVideos([post('a',3),post('a',3),post('b',2)],'owner',4).map(v=>v.id),['a','b']);
  assert.throws(()=>latestVideos([],'owner',4));
});

test('recognizes an existing reply by stable author ID', () => {
  assert.equal(authorReplied({reply_comment:[{user:{uid:'owner',nickname:'changed'}}]},'owner'),true);
  assert.equal(authorReplied({reply_comment:[{user:{uid:'other',nickname:'same'}}]},'owner'),false);
});

test('includes the newest creator video even when the public profile omits it', () => {
  const work=(id,time,extra={})=>({item_id_plain:id,anchor_user_id:'owner',media_type:4,title:'视频',create_time:time,...extra});
  const newest=work('778','发布于2026年10月18日 07:33');
  const works=[work('777','发布于2026年10月17日 12:21'),newest,work('776','发布于2026年10月16日 23:42'),
    work('775','发布于2026年10月16日 21:00'),work('774','发布于2026年10月14日 23:01'),work('773','发布于2026年10月13日 12:00')];
  assert.deepEqual(latestCreatorVideos(works,'owner').map(v=>v.id),['778','777','776','775']);
  assert.deepEqual(latestCreatorVideos(works,'owner',5).map(v=>v.id),['778','777','776','775','774']);
  assert.deepEqual(latestCreatorVideos(works,'owner',6).map(v=>v.id),['778','777','776','775','774','773']);
  assert.deepEqual(latestCreatorVideos(works,'owner',4,['778']).map(v=>v.id),['777','776','775','774']);
  assert.throws(()=>latestCreatorVideos(works,'someone-else',4,['778','777','776','775','774']),/账号/);
  assert.throws(()=>latestCreatorVideos(works,'owner',4,'778'),/名单/);
  assert.equal(latestCreatorVideos(works,'owner')[0].created_at,Date.parse('2026-10-18T07:33:00+08:00')/1000);
  assert.throws(()=>latestCreatorVideos([newest],'someone-else'),/账号/);
  assert.throws(()=>latestCreatorVideos([{...newest,create_time:'invalid'}],'owner'),/发布时间/);
});

test('rejects replies for older videos even if their comments are known', () => {
  const candidates=[{video_id:'old-video',comment_id:'c',content:'hello'}];
  const plan={replies:[{video_id:'old-video',comment_id:'c',action:'reply',text:'谢谢',reason:''}]};
  assert.throws(()=>validatePlan(plan,candidates,new Set(['new-video'])),/范围外/);
});

test('rejects invented comment IDs and duplicate replies', () => {
  const candidates=[{video_id:'v',comment_id:'c',content:'hello'}];
  const item={video_id:'v',comment_id:'c',action:'reply',text:'谢谢',reason:''};
  assert.throws(()=>validatePlan({replies:[{...item,comment_id:'invented'}]},candidates,new Set(['v'])));
  assert.throws(()=>validatePlan({replies:[item,item]},candidates,new Set(['v'])));
});

test('merges validated replies with the original author and comment context', () => {
  const candidates=[{video_id:'v',comment_id:'c',user_name:'用户',content:'可爱'}];
  const reply={video_id:'v',comment_id:'c',action:'reply',text:'谢谢喜欢😂',reason:''};
  const [result]=validatePlan({replies:[reply]},candidates,new Set(['v']));
  assert.equal(result.user_name,'用户');
  assert.equal(result.content,'可爱');
  assert.equal(keyFor('v','c'),'v:c');
});

test('replaces long, empty or contact-seeking model replies with a safe local reply', () => {
  for(const text of ['', '字'.repeat(181), '访问https://example.com', '加我微信']) {
    const [reply]=validatePlan({replies:[{video_id:'v',comment_id:'c',action:'reply',text}]},
      [{video_id:'v',comment_id:'c'}],new Set(['v']));
    assert.equal(reply.action,'reply');
    assert.notEqual(reply.text,text);
    assert.match(reply.reason,/^fallback:/);
  }
});

test('checks the newest video every tick and the other three only every thirty minutes', () => {
  const first=Date.parse('2026-10-17T12:00:00Z');
  assert.equal(fullCheckDue(undefined,first,30),true);
  assert.equal(fullCheckDue(new Date(first).toISOString(),first+10*60000,30),false);
  assert.equal(fullCheckDue(new Date(first).toISOString(),first+20*60000,30),false);
  assert.equal(fullCheckDue(new Date(first).toISOString(),first+30*60000,30),true);
});

test('retries a transient read once and does not retry a captcha or server rejection', async () => {
  const recoverable = ['recovers', 'invalid_json', 'connection_closed', 'tunnel_failure'];
  for (const scenario of [...recoverable, 'two_timeouts', 'two_connections', 'captcha', 'server_rejection']) {
    const session = new BrowserSession({});
    const navigations = [];
    let reads = 0;
    session.page = {
      goto:async (url,options)=>{assert.equal(options.waitUntil,'commit');navigations.push(url);},
      reload:async options=>{assert.equal(options.waitUntil,'commit');navigations.push('reload');},isClosed:()=>false,
    };
    session.verificationVisible = async()=>scenario === 'captcha';
    session.context = {waitForEvent:async()=>{
      reads++;
      if (['connection_closed','two_connections'].includes(scenario) && (reads === 1 || scenario === 'two_connections')) throw new Error('page.goto: net::ERR_CONNECTION_CLOSED');
      if (scenario === 'tunnel_failure' && reads === 1) throw new Error('page.goto: net::ERR_TUNNEL_CONNECTION_FAILED');
      if (['recovers','two_timeouts','captcha'].includes(scenario) && (reads === 1 || scenario === 'two_timeouts')) {
        throw Object.assign(new Error('read timeout'),{name:'TimeoutError'});
      }
      return {ok:()=>true,url:()=> 'https://fixture.invalid/aweme/v1/web/comment/list/',status:()=>200,
        headers:()=>({'content-type':'application/json'}),json:async()=>{
        if (scenario === 'invalid_json' && reads === 1) throw new SyntaxError('Empty response');
        return {status_code:scenario === 'server_rejection'?1:0,comments:[]};
      }};
    }};
    const result = session.readPageJson('https://fixture.invalid/video/777',()=>true);
    if (recoverable.includes(scenario)) assert.deepEqual(await result,{status_code:0,comments:[]});
    else await assert.rejects(result,scenario === 'captcha'?/验证码/:scenario === 'server_rejection'?/需要检查/:scenario === 'two_connections'?/ERR_CONNECTION_CLOSED/:/read timeout/);
    assert.deepEqual(navigations,[...recoverable,'two_timeouts','two_connections'].includes(scenario)
      ? ['https://fixture.invalid/video/777','reload'] : ['https://fixture.invalid/video/777']);
  }
});

test('reads a matching response body before the page action can discard it', async () => {
  const session=new BrowserSession({});
  let actionFinished=false,readEarly=false;
  session.context={waitForEvent:async()=>({ok:()=>true,json:async()=>{
    if(actionFinished)throw new Error('Response body discarded');
    readEarly=true;return{status_code:0,comments:[]};
  }})};
  session.page={goto:async()=>{await Promise.resolve();await Promise.resolve();actionFinished=true;}};
  assert.deepEqual(await session.readPageJson('https://fixture.invalid/video/777',()=>true),{status_code:0,comments:[]});
  assert.equal(readEarly,true);assert.equal(actionFinished,true);
});

test('response-body and page-action hangs both expire within the overall read deadline', async () => {
  for (const stage of ['body','action']) {
    const never = () => new Promise(()=>{});
    const context = {waitForEvent:async()=>({ok:()=>true,json:stage==='body'?never:async()=>({status_code:0})})};
    await assert.rejects(captureJson(context,()=>true,stage==='action'?never:async()=>{},20),
      error=>error.name==='TimeoutError'&&/超时/.test(error.message));
  }
});

test('keeps refreshed browser storage across pages and saves it only after the owner is checked', async () => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const os = require('node:os');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(),'douyin-session-test-'));
  let session;
  try {
    for (const file of ['auto-reply.cjs','reply-policy.cjs','comment-images.cjs','creator-reply.cjs']) {
      await fs.copyFile(path.resolve(__dirname,'..',file),path.join(temporary,file));
    }
    const driver = path.join(temporary,'.venv/Lib/site-packages/playwright/driver/package/index.js');
    await fs.mkdir(path.dirname(driver),{recursive:true});
    await fs.writeFile(driver,`module.exports = require(${JSON.stringify(path.resolve(__dirname,'../auto-reply.cjs'))}).loadPlaywright();`);
    const loginFile = path.join(temporary,'browser_data/login_state.json');
    await fs.mkdir(path.dirname(loginFile));
    await fs.writeFile(loginFile,JSON.stringify({cookies:[],local_storage:{fixture_token:'original'}}));
    const FixtureSession = require(path.join(temporary,'auto-reply.cjs')).BrowserSession;
    const config = {edge_path:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',owner:{uid:'owner'},latest_video_count:4};
    session = new FixtureSession(config);
    await session.open();
    await session.context.route('**/*',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>Isolated session</title>'}));
    await session.page.goto('https://www.douyin.com/session-fixture');
    assert.equal(await session.page.evaluate(()=>localStorage.getItem('fixture_token')),'original');
    await session.page.evaluate(()=>localStorage.setItem('fixture_token','refreshed'));
    await session.context.addCookies([
      {name:'fixture_cookie',value:'refreshed',domain:'.douyin.com',path:'/',expires:Math.floor(Date.now()/1000)+3600},
      {name:'fixture_session_cookie',value:'session-only',domain:'.douyin.com',path:'/'},
    ]);
    await session.page.reload();
    assert.equal(await session.page.evaluate(()=>localStorage.getItem('fixture_token')),'refreshed');
    const creator = require(path.join(temporary,'creator-reply.cjs'));
    creator.readCreatorWorks = async()=>[{item_id_plain:'777',anchor_user_id:'owner',media_type:4,title:'视频',create_time:'发布于2026年10月18日 07:33'}];
    await session.latest();
    await session.close();session = null;
    const saved = await fs.readFile(loginFile,'utf8');
    assert.equal(JSON.parse(saved).local_storage.fixture_token,'refreshed');
    assert.equal(JSON.parse(saved).cookies.find(cookie=>cookie.name==='fixture_cookie').value,'refreshed');
    const stale = JSON.parse(saved);
    stale.local_storage.fixture_token='stale';stale.cookies.find(cookie=>cookie.name==='fixture_cookie').value='stale';
    await fs.writeFile(loginFile,JSON.stringify(stale));
    const untouchedBackup=await fs.readFile(loginFile,'utf8');
    session = new FixtureSession(config);
    await session.open();
    assert.equal((await session.context.cookies()).find(cookie=>cookie.name==='fixture_cookie').value,'refreshed');
    assert.equal((await session.context.cookies()).find(cookie=>cookie.name==='fixture_session_cookie'),undefined);
    creator.readCreatorWorks = async()=>[{item_id_plain:'777',anchor_user_id:'other',media_type:4,title:'视频',create_time:'发布于2026年10月18日 07:33'}];
    await assert.rejects(session.latest(),/账号/);
    await session.close();session = null;
    assert.equal(await fs.readFile(loginFile,'utf8'),untouchedBackup);
  } finally {
    if (session) await session.close();
    assert.equal(path.dirname(path.resolve(temporary)),path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporary).startsWith('douyin-session-test-'));
    await fs.rm(temporary,{recursive:true,force:true});
  }
});


test('the Douyin browser uses native asset caching and direct connections without replaying submissions', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const http = require('node:http');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'douyin-proxy-test-'));
  let posts = 0, scripts = 0, styles = 0;
  const server = http.createServer((request, response) => {
    if (request.method === 'POST') { posts++; response.end('accepted'); return; }
    if (request.url === '/fixture.js') {
      scripts++; response.setHeader('Cache-Control', 'public, max-age=60');
      response.setHeader('Content-Type', 'application/javascript');
      response.end("document.getElementById('result').textContent='direct browser fixture';fetch('/publish',{method:'POST',body:'once'}).then(()=>document.body.dataset.submitted='once')");
    } else if (request.url === '/fixture.css') {
      styles++; response.setHeader('Cache-Control', 'public, max-age=60');
      response.setHeader('Content-Type', 'text/css'); response.end('#result{color:rgb(1,2,3)}');
    } else {
      response.setHeader('Content-Type', 'text/html');
      response.end('<p id="result">loading</p><link rel="stylesheet" href="/fixture.css"><script src="/fixture.js"></script>');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let session;
  try {
    for (const file of ['auto-reply.cjs', 'reply-policy.cjs', 'comment-images.cjs']) {
      await fs.copyFile(path.resolve(__dirname, '..', file), path.join(temporary, file));
    }
    const driver = path.join(temporary, '.venv/Lib/site-packages/playwright/driver/package/index.js');
    await fs.mkdir(path.dirname(driver), {recursive: true});
    await fs.writeFile(driver, `const actual = require(${JSON.stringify(path.resolve(__dirname, '../auto-reply.cjs'))}).loadPlaywright();
      module.exports = {chromium: {launchPersistentContext: (profile, options) => {
        require('node:assert/strict').ok(options.args.includes('--no-proxy-server') && !options.proxy);
        return actual.chromium.launchPersistentContext(profile, options);
      }}};`);
    const profile = path.join(temporary, 'browser_data/auto-reply-profile');
    await fs.mkdir(profile, {recursive: true});
    await fs.writeFile(path.join(profile, 'codex-owner.json'), JSON.stringify({uid: 'owner'}));
    const FixtureSession = require(path.join(temporary, 'auto-reply.cjs')).BrowserSession;
    session = new FixtureSession({edge_path: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', owner: {uid: 'owner'}});
    await session.open();
    for (let visit = 1; visit <= 2; visit++) {
      await session.page.goto(`http://127.0.0.1:${server.address().port}/visit/${visit}`, {timeout: 5000});
      await session.page.locator('body[data-submitted="once"]').waitFor({timeout: 5000});
      assert.equal(await session.page.locator('body').innerText(), 'direct browser fixture');
      assert.equal(await session.page.locator('#result').evaluate(element => getComputedStyle(element).color), 'rgb(1, 2, 3)');
      assert.equal(posts, visit);
    }
    assert.equal(scripts, 1); assert.equal(styles, 1);
  } finally {
    await session?.close();
    await new Promise(resolve => server.close(resolve));
    assert.equal(path.dirname(path.resolve(temporary)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporary).startsWith('douyin-proxy-test-'));
    await fs.rm(temporary, {recursive: true, force: true});
  }
});

test('scrolls the real comment list and ignores a repeated first-page response during pagination', async () => {
  const playwright=require('../auto-reply.cjs').loadPlaywright();
  const browser=await playwright.chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
  try {
    const context=await browser.newContext();const cursors=[];
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.pathname==='/video/777'){
        await route.fulfill({contentType:'text/html',body:`<!doctype html><body>
          <div id="list" style="height:180px;overflow:auto">
            <div data-e2e="comment-item" style="height:400px"><div id="tooltip_1">First</div>
              <div style="height:300px;overflow:auto"><div style="height:2000px">Nested wheel trap</div></div>
            </div>
          </div>
          <script>
            fetch('/aweme/v1/web/comment/list/?aweme_id=777&cursor=0');
            let loaded=false;
            document.getElementById('list').onscroll=async function(){
              if(loaded||this.scrollTop<this.scrollHeight-this.clientHeight-1)return;
              loaded=true;
              await fetch('/aweme/v1/web/comment/list/?aweme_id=777&cursor=0');
              await fetch('/aweme/v1/web/comment/list/?aweme_id=777&cursor=1');
              this.insertAdjacentHTML('beforeend','<div data-e2e="comment-item"><div id="tooltip_2">Second</div></div>');
            };
          </script>`});return;
      }
      if(url.pathname==='/aweme/v1/web/comment/list/'){
        const cursor=Number(url.searchParams.get('cursor'));cursors.push(cursor);
        await route.fulfill({contentType:'application/json',body:JSON.stringify({status_code:0,has_more:cursor===0?1:0,comments:[{cid:String(cursor+1),aweme_id:'777',user:{uid:'123'}}]})});return;
      }
      await route.abort();
    });
    const session=new BrowserSession({max_comments_per_video:50});session.context=context;session.page=await context.newPage();
    const target=await session.comments({id:'777',url:'https://fixture.invalid/video/777'},['1']);
    assert.deepEqual(target.map(comment=>comment.cid),['1']);assert.deepEqual(cursors,[0]);
    const comments=await session.comments({id:'777',url:'https://fixture.invalid/video/777'});
    assert.deepEqual(comments.map(comment=>comment.cid),['1','2']);assert.deepEqual(cursors,[0,0,0,1]);
  } finally {await browser.close();}
});

test('a completed submission or interrupted attempt is not sent again on the next run', async () => {
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const os = require('node:os');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(),'douyin-submit-test-'));
  try {
    for (const file of ['auto-reply.cjs','reply-policy.cjs','comment-images.cjs']) {
      await fs.copyFile(path.resolve(__dirname,'..',file),path.join(temporary,file));
    }
    const config={enabled:true,latest_video_count:4,owner:{uid:'owner'},model:'gpt-6.1-terra',complex_model:'gpt-6.1-terra',
      secondary_interval_minutes:30,max_replies_per_run:8,reply_interval_seconds:0};
    await fs.writeFile(path.join(temporary,'auto-reply.config.json'),JSON.stringify(config));
    await fs.mkdir(path.join(temporary,'browser_data'));
    const entries=Object.fromEntries(['sent','submitted','attempting','unconfirmed'].map((status,index)=>[`777:${index+1}`,{status}]));
    await fs.writeFile(path.join(temporary,'browser_data/auto-reply-state.json'),JSON.stringify({version:1,owner_uid:'owner',entries}));
    const fixture=require(path.join(temporary,'auto-reply.cjs'));
    let submissionCount=0;
    Object.assign(fixture.BrowserSession.prototype,{
      open:async function(){this.page={screenshot:async()=>{}};},close:async()=>{},
      latest:async()=>['777','776','775','774'].map(id=>({id,title:'像素宠物',url:`https://fixture.invalid/video/${id}`})),
      comments:async()=>[1,2,3,4,5].map(id=>({cid:String(id),text:'',user:{uid:'viewer',nickname:'测试用户'}})),
      replies:async()=>[],
      send:async item=>{
        assert.equal(item.comment_id,'5');submissionCount++;
        return {status:'submitted',text:item.text,parent_comment_id:item.comment_id,submitted_at:new Date().toISOString(),verified:false};
      },
    });
    const first=await fixture.run({send:true,newestOnly:true});
    const second=await fixture.run({send:true,newestOnly:true});
    assert.equal(first.status,'complete');
    assert.equal(first.submitted.length,1);
    assert.equal(first.submitted[0].verified,false);
    assert.equal(second.status,'no_new_comments');
    assert.equal(second.submitted.length,0);
    assert.equal(submissionCount,1);
    const saved=JSON.parse(await fs.readFile(path.join(temporary,'browser_data/auto-reply-state.json'),'utf8'));
    assert.equal(saved.entries['777:5'].status,'submitted');
    assert.equal(saved.paused,undefined);
  } finally {
    assert.equal(path.dirname(path.resolve(temporary)),path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporary).startsWith('douyin-submit-test-'));
    await fs.rm(temporary,{recursive:true,force:true});
  }
});

test('Gemini 4 Hydrogen uses one agy batch with all tools denied and never falls back to another model', async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const {PassThrough} = require('node:stream'), {EventEmitter} = require('node:events');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'douyin-hydrogen-test-'));
  t.after(() => fs.rm(temporary, {recursive: true, force: true}));
  const seen = [];
  t.mock.method(require('node:child_process'), 'spawn', (file, args, options) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.stdin = {
      end: async payload => {
        const settings = JSON.parse(await fs.readFile(args[args.indexOf('--settings') + 1], 'utf8'));
        seen.push({file, args, cwd: options.cwd, settings, payload: JSON.parse(payload)});
        const videos = JSON.parse(JSON.parse(payload).message.content.trim().split('\n').at(-1));
        const replies = videos.flatMap(v => v.comments.map(c => ({
          video_id: v.video_id, comment_id: c.comment_id, action: 'reply', text: '用的是示例工具～[呲牙]', reason: '',
        })));
        child.stdout.write(JSON.stringify({event: 'result', result: {
          status: 'SUCCESS', structured_output: {replies}, usage: {total_tokens: 4321},
        }}) + '\n');
        child.emit('exit', 0);
      },
    };
    return child;
  });
  const candidates = [
    {video_id: '9000000000000000001', video_title: '示例作品标题', comment_id: '101', content: '这是什么软件？'},
    {video_id: '9000000000000000001', video_title: '示例作品标题', comment_id: '102', content: '你手机号多少？'},
  ];
  const config = {
    model: 'gemini-4-hydrogen',
    complex_model: 'gemini-4-hydrogen',
    reasoning_effort: 'medium',
    agy_path: process.execPath,
    video_notes: {'9000000000000000001': '若网友问使用了什么软件，直接回答“示例工具”。'},
  };
  const batches = [];
  const plan = await generateRoutedPlan(config, candidates, temporary, generatePlan, batches);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].args[seen[0].args.indexOf('--model') + 1], 'gemini-4-hydrogen-medium');
  assert.equal(seen[0].settings.toolPermission, 'strict');
  assert.deepEqual(seen[0].settings.permissions, {deny: ['*']});
  assert.match(seen[0].payload.message.content, /示例工具/);
  assert.match(seen[0].payload.message.content, /去掉AI味/);
  assert.match(seen[0].payload.message.content, /\[捂脸\]\[笑哭\]/);
  assert.deepEqual(batches.map(b => b.model), ['gemini-4-hydrogen']);
  assert.equal(plan.replies.find(r => r.comment_id === '101').text, '用的是示例工具～[呲牙]');
  assert.equal(plan.replies.find(r => r.comment_id === '102').reason, 'fallback:privacy');
  const log = await fs.readFile(path.join(temporary, 'gemini-4-hydrogen', 'model.log'), 'utf8');
  assert.match(log, /tokens used\n4321/);
  await assert.rejects(generateRoutedPlan({...config, complex_model: 'gpt-6.1-terra'}, candidates, temporary), /不允许/);
});
