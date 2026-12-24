// ==UserScript==
// @name         SSM 论坛正文图片与视频下载
// @namespace    local.web-media-oneclick
// @version      1.0.3
// @updateURL    https://raw.githubusercontent.com/yangyangha1/web-media-oneclick-downloader/main/web-media-oneclick.user.js
// @downloadURL  https://raw.githubusercontent.com/yangyangha1/web-media-oneclick-downloader/main/web-media-oneclick.user.js
// @description  在论坛帖子页分别下载正文图片和视频附件，不绕过站点权限。
// @match        https://www.ssm.fun/topic/*
// @match        https://ssm.fun/topic/*
// @grant        GM_download
// @grant        GM_info
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// ==/UserScript==

(() => {
  'use strict';
  if (window.top !== window.self) return;
  if (!['www.ssm.fun','ssm.fun'].includes(location.hostname) || !location.pathname.startsWith('/topic/')) return;
  const IMAGE = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp']);
  const VIDEO = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv', 'avi', 'mkv']);
  const MIME = {'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/avif':'avif','image/bmp':'bmp',
    'video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov','video/ogg':'ogv','video/x-m4v':'m4v'};
  const all = new Set([...IMAGE,...VIDEO]);
  const DELAY = 300;
  const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
  const ownId = 'web-media-oneclick-panel';
  let busy = false;
  let last = null;
  const batches = new Map();
  const POST_BODY = '.cPost_contentWrap .ipsType_richText, article .ipsComment_content .ipsType_richText';
  const POST_DECOR = 'blockquote,.ipsQuote,.ipsQuote_contents,.ipsEmoji,.ipsEmoticon,.ipsUserPhoto,.ipsBadge,.ipsIcon,[data-emoji],[data-role="emoji"],[role="presentation"]';

  function httpURL(raw, base) {
    if (!raw || typeof raw !== 'string') return null;
    try {
      const u = new URL(raw, base);
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null;
      u.hash = '';
      return u;
    } catch { return null; }
  }
  function basename(u) {
    const part = u.pathname.split('/').pop() || '';
    try { return decodeURIComponent(part); } catch { return part; }
  }
  function getExt(u, type = '', hint = '') {
    for (const name of [hint, basename(u)]) {
      const match = name.match(/\.([a-z0-9]{2,5})$/i);
      if (match && all.has(match[1].toLowerCase())) return match[1].toLowerCase();
    }
    const mime = MIME[String(type).split(';')[0].trim().toLowerCase()];
    if (mime) return mime;
    for (const key of ['format','ext']) {
      const f = (u.searchParams.get(key)||'').toLowerCase();
      if (all.has(f)) return f;
    }
    return '';
  }
  function visible(node) {
    if (node.closest('[hidden],[aria-hidden="true"]')) return false;
    const s = getComputedStyle(node);
    return s.display !== 'none' && s.visibility !== 'hidden' && node.getClientRects().length > 0;
  }
  function inPostBody(node) {
    return Boolean(node.closest(POST_BODY)) && !node.closest(POST_DECOR);
  }
  function isPostImage(img) {
    if (!inPostBody(img) || !visible(img)) return false;
    const asset = httpURL(img.getAttribute('data-src') || img.currentSrc || img.getAttribute('src'), location.href);
    if (asset && /\/(?:emoji|emoticons|badges|ranks|avatars|reactions|sprites)\//i.test(asset.pathname)) return false;
    // A published attachment remains eligible even before its lazy image loads.
    if (img.hasAttribute('data-fileid') || img.closest('a[data-fileid]')) return true;
    const rect = img.getBoundingClientRect();
    return Math.max(img.naturalWidth,rect.width)>=128 && Math.max(img.naturalHeight,rect.height)>=96;
  }
  function sanitized(name) {
    return String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_')
      .replace(/\s+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '');
  }
  function makeName(u, ext, hint, index) {
    let stem = sanitized(hint || basename(u)).replace(/\.[a-z0-9]{2,5}$/i, '');
    if (!stem) stem = 'media';
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) stem += '_';
    const suffix = '-' + String(index).padStart(3,'0') + '.' + ext;
    const max = 180 - new TextEncoder().encode(suffix).length;
    let short = '';
    for (const c of stem) {
      if (new TextEncoder().encode(short+c).length > max) break;
      short += c;
    }
    return (short.trim().replace(/[. ]+$/g,'') || 'media') + suffix;
  }
  function errorText(e) {
    const code = typeof e === 'string' ? e : e?.error || 'unknown';
    let details = e?.details ?? e?.message ?? '';
    if (typeof details !== 'string') {
      try { details = JSON.stringify(details, (key,v) => /url|cookie|token|authorization|headers|secret|password/i.test(key)?undefined:v); }
      catch { details = ''; }
    }
    return (String(code) + (details ? ': ' + details : '')).replace(/https?:\/\/[^\s"'<>]+/gi,'[地址已隐藏]').slice(0,400);
  }
  function collect(kindFilter, root = document, base = location.href) {
    const candidates = new Map();
    const skipped = [];
    let unknown = 0;
    function add(raw, type, hint = '', native = null, forcedKind = '', dedupeKey = null) {
      const u = httpURL(raw, base);
      if (!u) return false;
      const ext = getExt(u, type, hint);
      const kind = IMAGE.has(ext) ? 'image' : VIDEO.has(ext) ? 'video' : '';
      if (!kind || kind !== kindFilter || (forcedKind && kind !== forcedKind)) return false;
      if (kind === 'image' && !['www.ssm.fun','ssm.fun','cdn.ssm.fun'].includes(u.hostname)) return false;
      // Do not modify signed query strings, add credentials or derive hidden URLs.
      const key = native ? u.href : (httpURL(dedupeKey, base)?.href || u.href);
      const current = candidates.get(key);
      if (current && (!native || current.native)) return true;
      candidates.set(key, {url:u.href, ext, kind, native, hint:hint || basename(u)});
      return true;
    }
    if (kindFilter === 'image') for (const img of root.querySelectorAll('img')) {
      if (!isPostImage(img)) continue;
      // Match the browser's displayed image, not its enclosing original/lightbox link.
      // An explicit site-owned download link is allowed to remain native.
      const link=img.closest('a[download][href]');
      const u=link && httpURL(link.getAttribute('href'),base);
      if (u && u.origin===new URL(base).origin &&
          add(u.href,'',link.getAttribute('download') || '',link,'image')) continue;
      const lazy=img.getAttribute('data-src');
      const loaded=img.complete && img.naturalWidth>0 &&
        (!lazy || img.naturalWidth>16 || img.naturalHeight>16);
      const choices=loaded ?
        [img.currentSrc,img.getAttribute('src'),lazy] :
        [lazy,img.currentSrc,img.getAttribute('src')];
      let ok=false;
      for(const src of choices) {
        if(add(src,'','',null,'image')) {ok=true;break;}
      }
      if(!ok) unknown++;
    }
    if (kindFilter === 'video') for (const video of root.querySelectorAll('video')) {
      if (!visible(video)) continue;
      // Refuse to extract indirect, encrypted or segmented media.
      if (video.mediaKeys || video.getAttribute('src')?.startsWith('blob:') || video.currentSrc?.startsWith('blob:')) {
        skipped.push('视频：播放器使用间接或受保护的媒体资源');
        continue;
      }
      let ok = false;
      const sources = [{src:video.currentSrc,type:''},{src:video.getAttribute('src'),type:video.getAttribute('type')}];
      // Invision Community declares lazy, browser-playable sources in the
      // public player markup. Do not inspect private APIs or derive URLs.
      for (const source of video.querySelectorAll('source[src], source[data-video-src]')) {
        for (const raw of [source.getAttribute('src'), source.getAttribute('data-video-src')]) {
          if (raw) sources.push({src:raw,type:source.getAttribute('type')});
        }
      }
      const playback = sources.find(s => {
        const u = httpURL(s.src,base);
        return u && VIDEO.has(getExt(u,s.type));
      });
      // The original forum download link lives inside the video as an HTML
      // fallback. Prefer its normal, server-authorized download action over
      // calling the playback CDN directly. Never modify its URL or credentials.
      if (video.classList.contains('ipsEmbeddedVideo')) {
        for (const anchor of video.querySelectorAll('a.ipsAttachLink[href]')) {
          const u = httpURL(anchor.getAttribute('href'),base);
          if (!u || u.origin !== new URL(base).origin ||
              u.pathname !== '/applications/core/interface/file/attachment.php') continue;
          const type = playback?.type || (anchor.dataset.fileext === 'mp4' ? 'video/mp4' : '');
          const hint = anchor.textContent.trim();
          if (add(u.href,type,hint,anchor,'video',playback?.src)) { ok=true;break; }
        }
      }
      if (!ok) for (const s of sources) {
        if (add(s.src,s.type,'',null,'video')) { ok=true;break; }
      }
      if (!ok) skipped.push('视频：没有可确认的直接视频文件');
    }
    for (const a of root.querySelectorAll('a[href]')) {
      if (!visible(a) || a.closest('video')) continue;
      if (kindFilter === 'image' && (!inPostBody(a) ||
          !a.hasAttribute('data-fileid') || [...a.querySelectorAll('img')].some(isPostImage))) continue;
      const u = httpURL(a.getAttribute('href'),base);
      if (!u) continue;
      // Only use the page's own explicit download action when same-origin.
      // A normal link to an unknown endpoint is not assumed to be a download.
      const name = a.getAttribute('download');
      const native = name !== null && u.origin === new URL(base).origin ? a : null;
      if (native) add(u.href,'',name || a.textContent.trim(),native);
      else add(u.href,'');
    }
    return {items:[...candidates.values()],skipped,unknown};
  }
  function buildPanel() {
    if (document.getElementById(ownId)) return null;
    const root = document.createElement('div'); root.id=ownId;
    const sh = root.attachShadow({mode:'open'});
    const css=document.createElement('style');
    css.textContent=`
      :host{all:initial;position:fixed;right:14px;bottom:14px;z-index:2147483646;font:14px/1.5 system-ui,sans-serif;color:#122333}
      button{background:#176bd2;color:white;border:0;border-radius:9px;padding:9px 13px;cursor:pointer;font:inherit;box-shadow:0 3px 13px #0004}
      button:disabled{opacity:.65;cursor:wait}
      .actions{display:flex;gap:8px;justify-content:flex-end}
      .box{margin-bottom:8px;width:min(350px,82vw);max-height:52vh;overflow:auto;background:#fff;border:1px solid #d6e1ec;border-radius:10px;padding:12px;box-shadow:0 4px 20px #0004}
      .box[hidden]{display:none} .title{font-weight:650}.stats{margin-top:5px}.errors{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;color:#922}
      .row{display:flex;justify-content:flex-end;gap:8px;margin-top:6px}.quiet{background:#4f6479;font-size:12px;padding:4px 8px}
    `;
    const box=document.createElement('div');box.className='box';box.hidden=true;
    const title=document.createElement('div'); title.className='title';title.textContent='本页媒体下载';
    const stats=document.createElement('div');stats.className='stats';stats.setAttribute('aria-live','polite');
    const errors=document.createElement('pre');errors.className='errors';
    const row=document.createElement('div');row.className='row';
    const close=document.createElement('button');close.className='quiet';close.textContent='收起';close.addEventListener('click',()=>box.hidden=true);row.append(close);
    box.append(title,stats,errors,row);
    const actions=document.createElement('div');actions.className='actions';
    const images=document.createElement('button');images.textContent='下载图片';
    const videos=document.createElement('button');videos.textContent='下载视频';
    images.addEventListener('click',()=>run('image'));
    videos.addEventListener('click',()=>run('video'));
    actions.append(images,videos);
    sh.append(css,box,actions);
    document.documentElement.append(root);
    return {root,box,title,stats,errors,buttons:[images,videos]};
  }
  function redraw(state) {
    if (!ui || state!==last) return;
    ui.title.textContent=state.kind==='image'?'本页正文图片下载':'本页视频下载';
    const done=state.rows.filter(r=>r.status==='complete').length;
    const submitted=state.rows.filter(r=>r.status==='submitted').length;
    const native=state.rows.filter(r=>r.status==='native').length;
    const failed=state.rows.filter(r=>r.status==='error').length;
    const queued=state.rows.filter(r=>r.status==='queued').length;
    const fetching=state.rows.filter(r=>r.status==='fetching').length;
    ui.stats.textContent='共 '+state.rows.length+' 项｜已完成 '+done+'｜已提交 '+submitted+'｜站内触发 '+native+'｜失败 '+failed+'｜待提交 '+queued+'｜读取中 '+fetching;
    const errors=state.rows.filter(r=>r.status==='error').map(r=>r.name+': '+r.error);
    if (state.kind==='video') {
      for (const r of state.rows.filter(r=>r.status==='native')) errors.push(r.name+': 已交给站内下载入口（请以浏览器记录为准）');
    }
    if (state.unknown) errors.push(state.unknown+' 张图片未能确认直接文件类型。');
    if (state.skipped.length) errors.push(...state.skipped);
    ui.errors.textContent=errors.join('\n');
  }
  // Images use standard page-context fetch, with ordinary browser CORS and
  // server permission checks. No custom Referer, credentials across origins,
  // privileged fetch, or retry after a server rejection. Videos never use it.
  async function savePostImage(item) {
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(),30000);
    try {
      const response = await fetch(item.url, {
        mode:'cors', credentials:'same-origin', signal:controller.signal
      });
      if (!response.ok) throw new Error('HTTP '+response.status+'：站点拒绝或未提供图片');
      const ct=(response.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase();
      const ext=MIME[ct];
      if (!ext || !IMAGE.has(ext)) throw new Error('响应不是受支持的图片类型');
      const length=Number(response.headers.get('Content-Length')||0);
      if (length>MAX_IMAGE_BYTES) throw new Error('图片超过 32 MB，未缓存');
      if (!response.body) throw new Error('浏览器没有提供可读取的图片响应');
      const reader=response.body.getReader();
      const chunks=[];let bytes=0;
      try {
        for (;;) {
          const {done,value}=await reader.read();
          if (done) break;
          bytes+=value.byteLength;
          if (bytes>MAX_IMAGE_BYTES) {
            await reader.cancel();
            throw new Error('图片超过 32 MB，已停止读取');
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      if (!bytes) throw new Error('图片响应为空');
      const blob=new Blob(chunks,{type:ct});
      const blobURL=URL.createObjectURL(blob);
      const a=document.createElement('a');
      a.href=blobURL;
      a.download=item.name.replace(/\.[a-z0-9]+$/i,'.'+ext);
      document.body.append(a);
      try {a.click();} finally {a.remove();setTimeout(()=>URL.revokeObjectURL(blobURL),30000);}
    } finally {
      clearTimeout(timer);
    }
  }
  async function run(kind) {
    if (busy) return;
    if (!ui) return;
    ui.box.hidden=false;
    ui.title.textContent=kind==='image'?'本页正文图片下载':'本页视频下载';
    const {items,skipped,unknown}=collect(kind);
    if (!items.length) {
      last=null;batches.delete(kind);
      ui.stats.textContent='没有可识别的直接媒体文件。';
      ui.errors.textContent=[...skipped, unknown ? unknown+' 张图片未能确认文件类型。':''].filter(Boolean).join('\n');
      return;
    }
    if (items.length>100 && !window.confirm('本页共有 '+items.length+' 项直接媒体，确认提交全部下载？')) return;
    const state={kind,rows:items.map((item,i)=>({...item,name:makeName(new URL(item.url),item.ext,item.hint,i+1),status:'queued'})),skipped,unknown};
    last=state;batches.set(kind,state);busy=true;ui.buttons.forEach(b=>b.disabled=true);redraw(state);
    // Browser manages the transfer. Submission is not a completion receipt.
    try {
      for (let i=0;i<state.rows.length;i++) {
        const item=state.rows[i];
        if (item.native) {
          try {
            const link=item.native;
            // This is the site's own explicitly identified same-origin file link.
            // Use ordinary HTML download semantics to avoid competing navigations;
            // keep the original href, login, click handlers, and browser controls.
            const markDownload=state.kind==='video' && !link.hasAttribute('download');
            if(markDownload) link.setAttribute('download','');
            try { link.click();item.status='native'; }
            finally { if(markDownload) link.removeAttribute('download'); }
          }
          catch(e) {item.status='error';item.error=errorText(e);}
        } else if (state.kind==='image') {
          item.status='fetching';redraw(state);
          try { await savePostImage(item); item.status='submitted'; }
          catch(e) {item.status='error';item.error=errorText(e);}
        } else if (typeof GM_download!=='function' || typeof GM_info==='undefined' || GM_info?.downloadMode!=='browser') {
          item.status='error';item.error='请在油猴设置启用浏览器 API 下载模式。';
        } else {
          item.status='submitted';
          const settle=(status,e)=>{
            if (item.status!=='submitted') return;
            item.status=status;if (e) item.error=errorText(e);redraw(state);
          };
          try {
            GM_download({url:item.url,name:item.name,mode:'browser',saveAs:false,conflictAction:'uniquify',
              onload:()=>settle('complete'),onerror:e=>settle('error',e||{error:'unknown'}),ontimeout:()=>settle('error',{error:'timeout'})});
          } catch(e) {settle('error',e);}
        }
        redraw(state);
        if (i<state.rows.length-1) await new Promise(resolve=>setTimeout(resolve,DELAY));
      }
    } finally {busy=false;ui.buttons.forEach(b=>b.disabled=false);}
  }
  const ui=buildPanel();
  if (ui && typeof GM_registerMenuCommand==='function') {
    GM_registerMenuCommand('下载本页正文图片',()=>run('image'));
    GM_registerMenuCommand('下载本页视频',()=>run('video'));
    for (const [kind,label] of [['image','图片'],['video','视频']]) {
      GM_registerMenuCommand('查看'+label+'下载状态',()=>{
        ui.box.hidden=false;
        if (batches.has(kind)) {last=batches.get(kind);redraw(last);}
        else {last=null;ui.title.textContent=label+'下载状态';ui.stats.textContent='尚未提交';ui.errors.textContent='';}
      });
    }
  }
})();


