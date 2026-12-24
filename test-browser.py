"""Synthetic browser regression. All requests are intercepted; no forum media is accessed."""
from pathlib import Path
import base64
from playwright.sync_api import sync_playwright, expect
SRC=Path(__file__).with_name("web-media-oneclick.user.js")
URL="https://www.ssm.fun/topic/fixture/"
HTML="""<!doctype html><meta charset=utf-8><style>img,video{width:210px;height:150px} .tiny{width:16px;height:16px}</style>
<header><img src="/logo.jpg"><img src="/avatar.jpg" width="200"><a href="/banner.jpg">banner</a></header>
<article class="cPost"><div class="ipsComment_content"><div class="cPost_contentWrap"><div class="ipsType_richText">
<a href="/original.png" data-fileid="1"><img src="/thumb.jpg" data-fileid="1"></a>
<img src="/plain.jpg"><img src="/plain.jpg">
<img data-fileid="2" data-src="/lazy.webp">
<img data-fileid="3" src="/placeholder.png" data-src="/forum-original.jpg">
<img src="/ignored.png" hidden>
<img class="ipsEmoji tiny" src="/emoji.png" data-fileid="4">
<img class="tiny" src="/decor.png">
<blockquote class="ipsQuote"><img data-fileid="5" src="/quote.jpg"></blockquote>
<a href="/standalone.png" data-fileid="6" data-fileext="png">standalone.png</a>
<video preload="none" src="/video.mp4"></video>
<video preload="none"><source src="/untyped-id" type="video/webm"></video>
<video preload="none" src="/stream.m3u8"></video>
<video class="ipsEmbeddedVideo" preload="none"><source data-video-src="https://cdn.ssm.fun/forum.mp4" type="video/mp4"><a class="ipsAttachLink" href="/applications/core/interface/file/attachment.php?id=3&amp;key=test">forum.mp4</a></video>
<video class="ipsEmbeddedVideo" preload="none"><source data-video-src="https://cdn.ssm.fun/forum.mp4" type="video/mp4"><a class="ipsAttachLink" href="/applications/core/interface/file/attachment.php?id=3&amp;key=test">forum.mp4</a></video>
<video preload="none"><source data-video-src="https://cdn.ssm.fun/direct.mp4" type="video/mp4"></video>
<a href="/movie.mov">video</a>
<a id="native" href="/attachment?id=42" download="attachment.mp4">explicit attachment</a>
</div></div></div></article>"""
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel="chrome",headless=True)
    page=browser.new_page()
    def route(r):
        if r.request.url in (URL,"https://example.test/topic/fixture/"):
            r.fulfill(content_type="text/html",body=HTML)
        elif r.request.url.endswith("/thumb.jpg"):
            # A harmless 1x1 PNG: browser has really loaded the displayed image.
            r.fulfill(content_type="image/png",body=base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=="))
        else:
            r.fulfill(status=404,content_type="text/plain",body="synthetic")
    page.route("**/*",route)
    page.goto(URL)
    page.evaluate("""() => {
      window.calls=[];window.nativeCalls=0;window.imageRequests=[];window.imageSaved=[];
      window.GM_info={downloadMode:'browser'};
      window.GM_download=req=>{calls.push(req); if(req.url.endsWith('movie.mov')) req.onerror({error:'not_succeeded',details:'Invalid filename'});else req.onload()};
      window.GM_registerMenuCommand=()=>{};
      window.fetch=async (url,options)=>{
        imageRequests.push({url,mode:options.mode,credentials:options.credentials});
        if(url.endsWith('plain.jpg')) return new Response('',{status:403});
        const ct=url.endsWith('.png')?'image/png':url.endsWith('.webp')?'image/webp':'image/jpeg';
        return new Response(new Uint8Array([1,2,3]),{headers:{'Content-Type':ct}});
      };
      const click=HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click=function(){
        if(this.href.startsWith('blob:')){imageSaved.push(this.download);return;}
        return click.call(this);
      };
      document.querySelector('#native').addEventListener('click',e=>{e.preventDefault();nativeCalls++});
      document.querySelectorAll('.ipsAttachLink').forEach(a=>a.addEventListener('click',e=>{e.preventDefault();nativeCalls++}));
    }""")
    page.wait_for_function("document.querySelector(\'img[src=\"/thumb.jpg\"]\').complete && document.querySelector(\'img[src=\"/thumb.jpg\"]\').naturalWidth>0")
    page.add_script_tag(path=str(SRC))
    assert page.evaluate("calls.length + imageRequests.length") == 0
    images=page.get_by_role("button",name="下载图片")
    videos=page.get_by_role("button",name="下载视频")
    expect(images).to_have_count(1);expect(videos).to_have_count(1)
    images.click()
    page.wait_for_function("imageRequests.length === 5 && imageSaved.length === 4")
    expect(images).to_be_enabled()
    assert page.evaluate("calls.length === 0 && nativeCalls === 0")
    assert page.evaluate("imageRequests.every(r=>r.mode==='cors' && r.credentials==='same-origin')")
    urls=page.evaluate("imageRequests.map(r=>r.url)")
    assert len(urls)==len(set(urls))
    assert set(urls)=={"https://www.ssm.fun/thumb.jpg","https://www.ssm.fun/plain.jpg","https://www.ssm.fun/lazy.webp","https://www.ssm.fun/forum-original.jpg","https://www.ssm.fun/standalone.png"},urls
    b=page.locator("#web-media-oneclick-panel")
    expect(b).to_contain_text("本页正文图片下载")
    expect(b).to_contain_text("已提交 4");expect(b).to_contain_text("失败 1")
    expect(b).to_contain_text("HTTP 403")
    videos.click()
    page.wait_for_function("calls.length === 4 && nativeCalls === 2")
    expect(videos).to_be_enabled()
    expect(b).to_contain_text("本页视频下载")
    expect(b).to_contain_text("已完成 3");expect(b).to_contain_text("站内触发 2");expect(b).to_contain_text("失败 1")
    assert page.evaluate("imageRequests.length===5")
    assert page.evaluate("calls.every(r=>r.mode==='browser' && !r.onprogress && r.saveAs===false)")
    urls=page.evaluate("calls.map(r=>r.url)")
    assert set(urls)=={"https://www.ssm.fun/video.mp4","https://www.ssm.fun/untyped-id","https://www.ssm.fun/movie.mov","https://cdn.ssm.fun/direct.mp4"}
    page.goto("https://example.test/topic/fixture/")
    page.add_script_tag(path=str(SRC))
    expect(page.locator("#web-media-oneclick-panel")).to_have_count(0)
    browser.close()
    print("PASS: forum-only scope, separate buttons, posted-body pictures, exclusions, normal CORS image success/403, unchanged video/native downloads")

