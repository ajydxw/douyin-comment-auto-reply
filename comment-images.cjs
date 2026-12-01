const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');

const cdns = ['douyinpic.com', 'byteimg.com', 'douyincdn.com'];
const placeholders = /^(?:\[(?:图片表情|图片|动图|表情包|贴纸)\]\s*)+$/u;
const clean = value => String(value || '').normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/gu, '').trim();
const picture = item => item.image_only === true || placeholders.test(clean(item.content));
const enabled = config => config.pure_image_piggyback === true && config.platform !== 'xiaohongshu' && config.model === 'gpt-6.1-terra';

function safeUrl(value) {
  try {
    const u = new URL(value);
    if (u.protocol === 'https:' && !u.username && !u.password && !u.port
      && cdns.some(d => u.hostname === d || u.hostname.endsWith('.' + d))) return u.href;
  } catch {}
}

function nativeImage(comment) {
  const text = clean(comment.text);
  if (text && !placeholders.test(text)) return; // A caption or a named emoji is answered as text.
  const photos = Array.isArray(comment.image_list) ? comment.image_list : [];
  const sources = photos.length ? photos : comment.sticker?.static_url ? [comment.sticker.static_url] : [];
  if (!sources.length && !text) return;
  const ids = [], urls = [];
  for (const [i, source] of sources.entries()) {
    const variants = [source?.thumb_url, source?.medium_url, source, source?.origin_url].filter(Boolean);
    ids.push(source?.origin_url?.uri || source?.uri || variants.find(v => v.uri)?.uri || (!photos.length && comment.sticker?.id_str));
    if (i === 0) for (const v of variants) for (const raw of Array.isArray(v.url_list) ? v.url_list : []) {
      const url = safeUrl(raw);
      if (url && !urls.includes(url)) urls.push(url);
    }
  }
  const key = ids.length && ids.every(id => typeof id === 'string' && id.trim())
    ? createHash('sha256').update(JSON.stringify(ids)).digest('hex') : '';
  return {key, urls: key ? urls.slice(0, 2) : []};
}

// Download only after an uncached, eligible text comment has paid for the batch.
async function withThumbnail(context, selection, file, generate) {
  if (!context || !selection?.media.urls.length) return generate();
  let page, thumbnail;
  try {
    try {
      page = await context.newPage();
      const origins = cdns.flatMap(d => ['https://' + d, 'https://*.' + d]).join(' ');
      await page.setContent(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${origins}; style-src 'unsafe-inline'; base-uri 'none'"><style>body{margin:0;background:white}img{display:block;max-width:256px;max-height:256px}</style>`);
      const loaded = await page.evaluate(async urls => {
        const img = document.body.appendChild(new Image());
        img.referrerPolicy = 'no-referrer';
        for (const url of urls) {
          const ok = await new Promise(resolve => {
            const done = value => { clearTimeout(timer); img.onload = img.onerror = null; resolve(value); };
            const timer = setTimeout(() => done(false), 4500);
            img.onload = () => done(img.naturalWidth >= 12 && img.naturalHeight >= 12);
            img.onerror = () => done(false);
            img.src = url;
          });
          if (ok) return true;
        }
        return false;
      }, selection.media.urls);
      if (loaded) {
        await page.locator('img').screenshot({path:file,type:'jpeg',quality:70,scale:'css',timeout:3000});
        const c = selection.candidate;
        thumbnail = {file, key:c.image_key, video_id:c.video_id, comment_id:c.comment_id};
      }
    } catch { /* Text replies and the local clarification still work if the CDN is unavailable. */ }
    finally { await page?.close().catch(() => {}); }
    return await generate(thumbnail);
  } finally { await fs.rm(file, {force:true}); }
}

function matches(thumbnail, c) {
  return Boolean(thumbnail?.key && c.image_only && thumbnail.key === c.image_key
    && thumbnail.video_id === c.video_id && thumbnail.comment_id === c.comment_id);
}

module.exports = {enabled, picture, nativeImage, withThumbnail, matches};
