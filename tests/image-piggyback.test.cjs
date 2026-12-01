const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {generatePlan,generateRoutedPlan} = require('../auto-reply.cjs');
const {enabled,nativeImage,withThumbnail,matches} = require('../comment-images.cjs');
const {collect,render,DAY} = require('../image-usage-report.cjs');

const config = {model:'gpt-6.1-terra',pure_image_piggyback:true};
const photo = (asset,urls) => ({origin_url:{uri:asset},thumb_url:{url_list:urls}});
const item = {video_id:'10',comment_id:'20',image_only:true,image_key:'key',content:'[图片表情]'};
const attachment = {video_id:'10',comment_id:'20',key:'key',file:'example.jpg'};
async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(),'douyin-img-test-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  return dir;
}

test('classifies native photos and stickers, with no attachment on captioned comments or named emojis',()=>{
  const src = photo('asset1',['http://p.douyinpic.com/a','https://byteimg.com.example.org/a','https://u@p.douyinpic.com/a',
    'https://p.douyinpic.com:333/a','https://p.douyinpic.com/a?sig=1']);
  const raw = {text:'',image_list:[src]};
  const media=nativeImage(raw);
  assert.deepEqual(media.urls,['https://p.douyinpic.com/a?sig=1']);assert.equal(media.key.length,64);
  assert.equal(media.key,nativeImage({text:' [图片表情] ',image_list:[photo('asset1',['https://p.byteimg.com/a?sig=2'])]}).key);
  assert.notEqual(media.key,nativeImage({text:'',image_list:[src,photo('asset2',[])]}).key);
  assert.deepEqual(media.urls,nativeImage({text:'',image_list:[src,photo('asset2',['https://p.byteimg.com/second'])]}).urls);
  for(const text of ['好可爱[图片表情]','[笑哭]','😂','[图片] 这是啥','[比心][图片表情]']) assert.equal(nativeImage({...raw,text}),undefined);
  assert.equal(nativeImage({text:'',image_list:[]}),undefined);
  assert.deepEqual(nativeImage({text:'[图片]'}),{key:'',urls:[]});
  assert.ok(nativeImage({text:'[动图]',sticker:{id_str:'123',static_url:{url_list:['https://p.byteimg.com/a.jpg']}}}).key);
  assert.equal(enabled({...config,platform:'xiaohongshu'}),false);
  assert.equal(matches({...attachment,video_id:'11'},item),false);
});

test('only an eligible text batch can use one matching image; mismatches fall back without attachments',async t=>{
  const dir=await temp(t), calls=[];
  const generate=async(_config,batch,_dir,thumb)=>{
    calls.push({batch,thumb});
    return {replies:batch.map(c=>({video_id:c.video_id,comment_id:c.comment_id,action:'reply',text:'这表情很到位～',reason:''}))};
  };
  const text={video_id:'11',comment_id:'30',content:'好可爱'};
  const second={...item,comment_id:'21'};
  await generateRoutedPlan(config,[item,second],dir,generate,[],attachment);
  await generateRoutedPlan(config,[item,{...text,content:''}],dir,generate,[],attachment);
  assert.equal(calls.length,0);
  await assert.rejects(generatePlan(config,[item],dir,attachment),/文字批次/);
  await assert.rejects(generatePlan(config,[item,text,second],dir,attachment),/文字批次/);
  const mixed=await generateRoutedPlan(config,[item,second,text],dir,generate,[],attachment);
  assert.equal(calls.length,1);assert.deepEqual(calls[0].batch,[text,item]);assert.equal(calls[0].thumb,attachment);
  assert.deepEqual(mixed.replies.map(c=>[c.comment_id,Boolean(c.image_used)]),[['30',false],['20',true]]);
  const fallback=await generateRoutedPlan(config,[item,text],dir,generate,[],{...attachment,key:'changed'});
  assert.deepEqual(calls[1].batch,[text]);assert.equal(calls[1].thumb,undefined);
  assert.equal(fallback.replies.find(c=>c.comment_id==='20').reason,'fallback:image_unavailable');
});

test('thumbnail is cropped to the image bounds, shrunk to 256px and removed after the shared call',async t=>{
  const dir=await temp(t), file=path.join(dir,'thumb.jpg');
  const {chromium}=require('../auto-reply.cjs').loadPlaywright();
  const browser=await chromium.launch({channel:'msedge',headless:true});
  t.after(()=>browser.close());
  const context=await browser.newContext(), helper=await context.newPage();
  const src=await helper.evaluate(()=>{
    const c=document.createElement('canvas');c.width=900;c.height=450;
    c.getContext('2d').fillRect(0,0,900,450);return c.toDataURL().split(',')[1];
  });
  let reads=0;
  await context.route('**/*',route=>{
    if(route.request().url()==='https://p.douyinpic.com/cat') {
      reads++;return route.fulfill({contentType:'image/png',body:Buffer.from(src,'base64')});
    }
    return route.abort();
  });
  await withThumbnail(context,null,file,thumb=>assert.equal(thumb,undefined));assert.equal(reads,0);
  await withThumbnail(context,{candidate:item,media:{urls:['https://p.douyinpic.com/cat']}},file,async thumb=>{
    assert.ok(matches(thumb,item));const jpg=await fs.readFile(file);
    assert.deepEqual(await helper.evaluate(async data=>{
      const im=new Image();im.src='data:image/jpeg;base64,'+data;await im.decode();return [im.naturalWidth,im.naturalHeight];
    },jpg.toString('base64')),[256,128]);
  });
  assert.equal(reads,1);await assert.rejects(fs.access(file),{code:'ENOENT'});
  await withThumbnail(context,{candidate:item,media:{urls:['https://p.douyinpic.com/missing']}},file,thumb=>assert.equal(thumb,undefined));
});

test('daily totals separate actual batch usage and native receipts; comparison waits for three complete days',async t=>{
  const dir=await temp(t),start=Date.parse('2026-11-19T12:00:00Z');
  const runs=path.join(dir,'comments-output','auto-runs');
  async function log(at,usage,meta) {
    const folder=path.join(runs,new Date(at).toISOString().replace(/[:.]/g,'-'),'gpt-6.1-terra');
    await fs.mkdir(folder,{recursive:true});
    if(usage)await fs.writeFile(path.join(folder,'model.log'),'tokens used\r\n'+usage+'\r\n');
    if(meta)await fs.writeFile(path.join(folder,'batch-input.json'),JSON.stringify(meta));
  }
  await log(start-DAY,'10,000');await log(start+100,'12,500',{images:1,text_comments:2});
  await log(start+200,null,{images:1,text_comments:2});await log(start+DAY+100,'123',{images:0,text_comments:1});
  await fs.mkdir(path.join(dir,'browser_data'));
  const entries={};
  for (let i=0;i<40;i++) entries[i]={status:'submitted',acknowledged:true,submitted_at:new Date(start+(i<20?-1:1)*1000).toISOString(),image_used:i===20};
  entries.unknown={status:'unconfirmed',acknowledged:true,submitted_at:new Date(start+1000).toISOString()};
  entries.unknown.reanswers=[{status:'unconfirmed',acknowledged:false,submitted_at:new Date(start+1000).toISOString()},
    ...[-1000,1000].map(offset=>({status:'submitted',acknowledged:true,submitted_at:new Date(start+offset).toISOString()}))];
  await fs.writeFile(path.join(dir,'browser_data','auto-reply-state.json'),JSON.stringify({entries}));
  const now=start+DAY+180000, rows=collect(dir,start,now);
  assert.deepEqual(rows[3],{calls:1,tokens:12500,missing:1,mixedTokens:12500,images:1,unknownImages:1,solo:0,replies:21,imageReplies:1});
  const {notice,markdown}=render(start,now,rows);
  assert.match(notice,/第 1 天.*12,500.*确认回复 21 条，带图 2 张/u);
  assert.doesNotMatch(markdown,/[+-]\d+\.\d+%|启用前 72 小时/u);assert.match(markdown,/进行中/u);assert.equal(rows[4].tokens,123);
  const end=start+3*DAY+180000,final=render(start,end,collect(dir,start,end));
  assert.match(final.markdown,/启用前 72 小时/u);assert.match(final.notice,/总 token \+26.2%，每百条确认回复的 token \+26.2%/u);
  assert.match(final.notice,/用量缺失批次/u);
});
