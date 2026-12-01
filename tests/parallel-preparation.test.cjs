const test = require('node:test');
const assert = require('node:assert/strict');
const {prepareWithPreflight} = require('../auto-reply.cjs');

test('model preparation and read-only preflight overlap without waiting for each other', async () => {
  let releaseModel, releaseRead;
  const modelReady = new Promise(resolve => { releaseModel = resolve; });
  const readReady = new Promise(resolve => { releaseRead = resolve; });
  const timings = {};
  const result = await prepareWithPreflight(async () => {
    releaseModel(); await readReady; return {replies: ['draft']};
  }, async () => {
    releaseRead(); await modelReady; return ['comment'];
  }, timings);
  assert.deepEqual(result.model, {replies: ['draft']});
  assert.deepEqual(result.checked, {status: 'fulfilled', value: ['comment']});
  assert.ok(timings.parallel_ms >= Math.max(timings.model_ms, timings.preflight_ms));
});

test('failed preflight retains the completed model draft and reports the read failure', async () => {
  const error = Error('wrong owner');
  const result = await prepareWithPreflight(async () => ({replies: ['draft']}), async () => { throw error; }, {});
  assert.deepEqual(result.model, {replies: ['draft']});
  assert.equal(result.checked.status, 'rejected');
  assert.equal(result.checked.reason, error);
});

test('model failure waits for outstanding browser reads to settle before returning', async () => {
  let releaseRead, finished = false, returned = false;
  const readReady = new Promise(resolve => { releaseRead = resolve; });
  const pending = prepareWithPreflight(async () => { throw Error('model unavailable'); }, async () => {
    await readReady; finished = true;
  }, {}).catch(error => { returned = true; assert.ok(finished); throw error; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(returned, false);
  releaseRead();
  await assert.rejects(pending, /model unavailable/);
});

test('worker never sends after failed or changed preflight and preserves its generated draft', async () => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'douyin-parallel-check-'));
  try {
    await fs.mkdir(path.join(root, 'browser_data'));
    for (const file of ['auto-reply.cjs', 'reply-policy.cjs', 'comment-images.cjs']) await fs.copyFile(path.join(__dirname, '..', file), path.join(root, file));
    const owner = '123', config = {enabled:true,owner:{uid:owner},latest_video_count:6,model:'gpt-6.1-terra',complex_model:'gpt-6.1-terra',secondary_interval_minutes:30,max_replies_per_run:4,reply_interval_seconds:0};
    await fs.writeFile(path.join(root, 'auto-reply.config.json'), JSON.stringify(config));
    const worker = require(path.join(root, 'auto-reply.cjs'));
    const video = {id:'777',title:'fixture',created_at:1}, comment = {cid:'456',aweme_id:'777',text:'',create_time:1,user:{uid:'789',nickname:'viewer'}};
    let mode = 'failed', sends = 0;
    Object.assign(worker.BrowserSession.prototype, {
      open:async function(){this.page={screenshot:async()=>{}};}, close:async()=>{}, latest:async()=>[video], replies:async()=>[],
      comments:async(_video, needed=[])=>{
        if (needed.length && mode === 'failed') throw Error('preflight read failed');
        return [needed.length && mode === 'changed' ? {...comment,text:'changed'} : comment];
      },
      send:async()=>{sends++;return {status:'submitted',acknowledged:true};},
    });
    let result = await worker.run({send:true,allFour:true});
    assert.match(result.errors.join(' '), /preflight read failed/); assert.equal(sends, 0);
    const stateFile = path.join(root, 'browser_data/auto-reply-state.json');
    assert.ok(JSON.parse(await fs.readFile(stateFile, 'utf8')).pending_plans['777:456']);
    mode = 'changed'; result = await worker.run({send:true,allFour:true});
    assert.ok(result.skipped.some(item=>item.reason==='comment_changed_or_missing')); assert.equal(sends, 0);
    mode = 'success'; result = await worker.run({send:true,allFour:true});
    assert.equal(result.submitted.length, 1); assert.equal(sends, 1);
    await worker.run({send:true,allFour:true}); assert.equal(sends, 1);
  } finally {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    assert.ok(path.basename(root).startsWith('douyin-parallel-check-'));
    await fs.rm(root, {recursive:true,force:true});
  }
});
