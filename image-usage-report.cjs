const fs = require('node:fs');
const path = require('node:path');

const DAY = 86400000;
const reportName = '抖音评论图片用量日报.md';
const read = file => JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/u,''));
const time = ms => new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Taipei',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(ms);
const fmt = n => Math.round(n).toLocaleString('en-US');
const rate = row => row.replies && (row.calls || !row.missing) ? row.tokens * 100 / row.replies : null;
const blank = () => ({calls:0, tokens:0, missing:0, mixedTokens:0, images:0, unknownImages:0, solo:0, replies:0, imageReplies:0});

function collect(root, start, now) {
  if (!Number.isFinite(start) || !Number.isFinite(now) || now < start) throw Error('图片试用起点无效。');
  const first = start - 3 * DAY, end = Math.min(now,start + 3 * DAY);
  const rows = Array.from({length:6},blank);
  const bucket = ms => ms >= first && ms < end ? rows[Math.floor((ms-first)/DAY)] : undefined;
  const runs = path.join(root,'comments-output','auto-runs');
  for (const name of fs.readdirSync(runs)) {
    const match = /^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/u.exec(name);
    if (!match) continue;
    const row = bucket(Date.parse(`${match[1]}:${match[2]}:${match[3]}.${match[4]}Z`));
    if (!row) continue;
    const dir = path.join(runs,name,'gpt-6.1-terra');
    if (!fs.existsSync(dir)) continue;
    const metaFile = path.join(dir,'batch-input.json'), log = path.join(dir,'model.log');
    const meta = fs.existsSync(metaFile) ? read(metaFile) : null;
    const images = meta?.images || 0;
    if (images && !(meta.text_comments > 0)) row.solo++;
    // Read the same CLI counter on both sides of the change, including interrupted runs with a recorded total.
    const matches = fs.existsSync(log) ? [...fs.readFileSync(log,'utf8').matchAll(/^tokens used[ \t]*\r?\n[ \t]*([\d,]+)[ \t]*\r?$/gmi)] : [];
    if (!matches.length) { row.missing++; row.unknownImages += images; continue; }
    const tokens = Number(matches.at(-1)[1].replaceAll(',',''));
    row.calls++; row.tokens += tokens; row.images += images;
    if (images) row.mixedTokens += tokens;
  }
  const ledger = read(path.join(root,'browser_data','auto-reply-state.json'));
  function countReply(item) {
    const row = bucket(Date.parse(item.submitted_at));
    if (row && item.status === 'submitted' && item.acknowledged === true) {
      row.replies++;
      if (item.image_used === true) row.imageReplies++;
    }
  }
  for (const item of Object.values(ledger.entries)) {
    countReply(item);
    for (const correction of item.reanswers || []) countReply(correction);
  }
  return rows;
}

function render(start, now, rows) {
  function sum(part) {
    const total=blank();
    for (const r of part) for (const k of Object.keys(total)) total[k]+=r[k];
    return total;
  }
  function change(before,after) {
    if (!before || after===null) return '样本不足';
    const pct=(after / before - 1)*100;
    return (pct>=0?'+':'')+pct.toFixed(1)+'%';
  }
  const knownTotal=r=>r.calls || !r.missing ? r.tokens : null;
  const complete=Math.min(3,Math.floor((now-start)/DAY)), days=Math.min(3,Math.max(1,Math.ceil((now-start)/DAY)));
  const trial=sum(rows.slice(3)), reportDay=Math.max(1,complete), last=rows[reportDay+2];
  const lines=['# 抖音评论图片用量日报','',
    `试用从 ${time(start)} 至 ${time(start+3*DAY)}（台北时间）。本次更新于 ${time(now)}。`,'',
    '| 时段 | 已知模型批次 | 已知总 token | 确认回复 | 每百条确认回复的 token | 带图数 | 带图批次已知 token | 图片回复获确认 | 用量缺失批次 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'];
  function row(label,r) {
    const per100=rate(r);
    lines.push(`| ${label} | ${fmt(r.calls)} | ${knownTotal(r)===null?'待回报':fmt(r.tokens)} | ${fmt(r.replies)} | ${per100===null?'—':fmt(per100)} | ${r.images+r.unknownImages} | ${fmt(r.mixedTokens)} | ${r.imageReplies} | ${r.missing} |`);
  }
  for (let i=0;i<days;i++) row(`第 ${i+1} 天 · ${time(start+i*DAY)} 起${i>=complete?'（进行中）':''}`,rows[i+3]);
  let notice=`第 ${reportDay} 天${knownTotal(last)===null?'模型用量尚待回报':'已知 '+fmt(last.tokens)+' token'}，确认回复 ${last.replies} 条，带图 ${last.images+last.unknownImages} 张。`;
  if (complete===3) {
    const base=sum(rows.slice(0,3));
    row('启用前 72 小时',base);row('试用 72 小时',trial);
    notice=`72 小时实测，总 token ${change(knownTotal(base),knownTotal(trial))}，每百条确认回复的 token ${change(rate(base),rate(trial))}。带图 ${trial.images+trial.unknownImages} 张。`;
    if (!trial.images) notice+=' 缺少带用量的图片样本，暂时无法判断图片的影响。';
    if (base.missing || trial.missing) notice+=` 有用量缺失批次（启用前 ${base.missing}，试用期 ${trial.missing}），百分比仅反映已知记录。`;
  }
  lines.push('',notice,'',`单独为图片调用模型的批次共 ${trial.solo} 个。另有 ${trial.unknownImages} 张图片所在批次尚无用量记录。`,'',
    '用量取自同一模型 Codex 运行日志的 tokens used，回复数量取自抖音的成功回执。带图批次的总量包含同批文字和回复。订阅只提供用量记录，无法拆出单张图的实际 token 或逐条人民币费用。',
    '前两天只记录实测数据，满 72 小时后比较前后两个时段。每百条的指标用于减小评论量变化的影响，回复长度、缓存、重试也会影响结果。','');
  return {markdown:lines.join('\n'),notice};
}

if (require.main === module) {
  const start = Date.parse(read(path.join(__dirname,'auto-reply.config.json')).image_trial_started_at), now = Date.now();
  const {markdown,notice} = render(start,now,collect(__dirname,start,now));
  const file = path.join(__dirname,'comments-output',reportName), temp = file+'.'+process.pid+'.tmp';
  fs.writeFileSync(temp,markdown); fs.renameSync(temp,file); console.log(notice);
}
module.exports = {collect,render,DAY};
