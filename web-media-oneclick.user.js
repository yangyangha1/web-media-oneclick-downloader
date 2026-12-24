// ==UserScript==
// @name         网页图片与视频一键下载（直链与站内附件）
// @namespace    local.web-media-oneclick
// @version      1.0.0
// @updateURL    https://raw.githubusercontent.com/yangyangha1/web-media-oneclick-downloader/main/web-media-oneclick.user.js
// @downloadURL  https://raw.githubusercontent.com/yangyangha1/web-media-oneclick-downloader/main/web-media-oneclick.user.js
// @description  手动触发，识别当前网页已公开的图片、视频直链和明确下载附件。不绕过限制。
// @match        https://*/*
// @match        http://*/*
// @grant        GM_download
// @grant        GM_info
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @noframes
// ==/UserScript==

(() => {
  'use strict';
  if (window.top !== window.self) return;
  const IMAGE = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp', 'ico']);
  const VIDEO = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv', 'avi', 'mkv']);
  const MIME = {'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/avif':'avif','image/bmp':'bmp',
    'video/mp4':'mp4','video/webm':'webm','video/quicktime':'mov','video/ogg':'ogv','video/x-m4v':'m4v'};
  const all = new Set([...IMAGE,...VIDEO]);
  const DELAY = 300;
  const ownId = 'web-media-oneclick-panel';
  let busy = false;
  let last = null;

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
  function collect(root = document, base = location.href) {
    const candidates = new Map();
    const skipped = [];
    let unknown = 0;
    function add(raw, type, hint = '', native = null, forcedKind = '', dedupeKey = null) {
      const u = httpURL(raw, base);
      if (!u) return false;
      const ext = getExt(u, type, hint);
      const kind = IMAGE.has(ext) ? 'image' : VIDEO.has(ext) ? 'video' : '';
      if (!kind || (forcedKind && kind !== forcedKind)) return false;
      // Do not modify signed query strings, add credentials or derive hidden URLs.
      const key = httpURL(dedupeKey, base)?.href || u.href;
      const current = candidates.get(key);
      if (current && (!native || current.native)) return true;
      candidates.set(key, {url:u.href, ext, kind, native, hint:hint || basename(u)});
      return true;
    }
    for (const img of root.querySelectorAll('img')) {
      if (!visible(img)) continue;
      // Prefer a visibly linked image original when the page actually exposes it.
      const link = img.closest('a[href]');
      const linked = link && add(link.getAttribute('href'), '', '', null, 'image');
      if (linked) continue;
      let ok = false;
      const lazy = img.getAttribute('data-src');
      const choices = img.hasAttribute('data-fileid') && lazy ? [lazy, img.currentSrc, img.getAttribute('src')] :
        [img.currentSrc, img.getAttribute('src'), lazy, img.getAttribute('data-original')];
      for (const src of choices) {
        if (add(src,'','',null,'image')) { ok=true;break; }
      }
      if (!ok) unknown++;
    }
    for (const video of root.querySelectorAll('video')) {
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
        sources.push({src:source.getAttribute('src') || source.getAttribute('data-video-src'),type:source.getAttribute('type')});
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
    const btn=document.createElement('button');btn.textContent='下载本页媒体';
    btn.addEventListener('click',run);
    sh.append(css,box,btn);
    document.documentElement.append(root);
    return {root,box,stats,errors,btn};
  }
  function redraw(state) {
    if (!ui || state!==last) return;
    const done=state.rows.filter(r=>r.status==='complete').length;
    const submitted=state.rows.filter(r=>r.status==='submitted').length;
    const native=state.rows.filter(r=>r.status==='native').length;
    const failed=state.rows.filter(r=>r.status==='error').length;
    const queued=state.rows.filter(r=>r.status==='queued').length;
    ui.stats.textContent='共 '+state.rows.length+' 项｜已完成 '+done+'｜已提交 '+submitted+'｜站内触发 '+native+'｜失败 '+failed+'｜待提交 '+queued;
    const errors=state.rows.filter(r=>r.status==='error').map(r=>r.name+': '+r.error);
    if (state.unknown) errors.push(state.unknown+' 张图片未能确认直接文件类型。');
    if (state.skipped.length) errors.push(...state.skipped);
    ui.errors.textContent=errors.join('\n');
  }
  async function run() {
    if (busy) return;
    if (!ui) return;
    ui.box.hidden=false;
    const {items,skipped,unknown}=collect();
    if (!items.length) {
      ui.stats.textContent='没有可识别的直接媒体文件。';
      ui.errors.textContent=[...skipped, unknown ? unknown+' 张图片未能确认文件类型。':''].filter(Boolean).join('\n');
      return;
    }
    if (items.length>100 && !window.confirm('本页共有 '+items.length+' 项直接媒体，确认提交全部下载？')) return;
    const state={rows:items.map((item,i)=>({...item,name:makeName(new URL(item.url),item.ext,item.hint,i+1),status:'queued'})),skipped,unknown};
    last=state;busy=true;ui.btn.disabled=true;redraw(state);
    // Browser manages the transfer. Submission is not a completion receipt.
    try {
      for (let i=0;i<state.rows.length;i++) {
        const item=state.rows[i];
        if (item.native) {
          try { item.native.click();item.status='native'; }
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
    } finally {busy=false;ui.btn.disabled=false;}
  }
  const ui=buildPanel();
  if (ui && typeof GM_registerMenuCommand==='function') {
    GM_registerMenuCommand('一键下载本页图片和视频',run);
    GM_registerMenuCommand('查看上次下载状态',()=>{ui.box.hidden=false;if(last)redraw(last);});
  }
})();
