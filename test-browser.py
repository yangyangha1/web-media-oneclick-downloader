"""Synthetic video-only regression; no real site media accessed."""
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

SRC=Path(__file__).with_name("web-media-oneclick.user.js")
URL="https://www.ssm.fun/topic/fixture/"
HTML="""<!doctype html><meta charset=utf-8><style>video{width:210px;height:150px}</style>
<article><img src="/sample.jpg"><a href="/sample.jpg" download="sample.jpg">image</a>
<video preload="none" src="/video.mp4"></video>
<video preload="none"><source src="/untyped-id" type="video/webm"></video>
<video preload="none" src="/stream.m3u8"></video>
<video class="ipsEmbeddedVideo" preload="none"><source data-video-src="https://cdn.ssm.fun/forum.mp4" type="video/mp4"><a class="ipsAttachLink" href="/applications/core/interface/file/attachment.php?id=3&amp;key=test">forum.mp4</a></video>
<video class="ipsEmbeddedVideo" preload="none"><source data-video-src="https://cdn.ssm.fun/forum.mp4" type="video/mp4"><a class="ipsAttachLink" href="/applications/core/interface/file/attachment.php?id=3&amp;key=test">forum.mp4</a></video>
<video preload="none"><source data-video-src="https://cdn.ssm.fun/direct.mp4" type="video/mp4"></video>
<a href="/movie.mov">video</a>
<a id="native" href="/attachment?id=42" download="attachment.mp4">explicit attachment</a>
</article>"""
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel="chrome",headless=True)
    page=browser.new_page()
    def route(r):
        if r.request.url in (URL,"https://example.test/topic/fixture/"):
            r.fulfill(content_type="text/html",body=HTML)
        else:
            r.fulfill(status=404,content_type="text/plain",body="synthetic")
    page.route("**/*",route)
    page.goto(URL)
    page.evaluate("""() => {
      window.calls=[];window.nativeCalls=0;window.menus=[];window.fetchCalls=0;
      window.GM_info={downloadMode:'browser'};
      window.GM_download=req=>{calls.push(req); if(req.url.endsWith('movie.mov')) req.onerror({error:'not_succeeded',details:'Invalid filename'});else req.onload()};
      window.GM_registerMenuCommand=(name)=>menus.push(name);
      window.fetch=()=>{fetchCalls++;throw Error('unexpected script fetch')};
      document.querySelector('#native').addEventListener('click',e=>{e.preventDefault();nativeCalls++});
      document.querySelectorAll('.ipsAttachLink').forEach(a=>a.addEventListener('click',e=>{e.preventDefault();nativeCalls++}));
      document.querySelector('a[download="sample.jpg"]').addEventListener('click',e=>{e.preventDefault();throw Error('unexpected image click')});
    }""")
    page.add_script_tag(path=str(SRC))
    assert page.evaluate("calls.length + nativeCalls + fetchCalls") == 0
    assert page.evaluate("menus") == ["下载本页视频","查看视频下载状态"]
    expect(page.get_by_role("button",name="下载图片")).to_have_count(0)
    videos=page.get_by_role("button",name="下载视频 v1.0.5",exact=True)
    expect(videos).to_have_count(1)
    videos.click()
    page.wait_for_function("calls.length === 4 && nativeCalls === 2")
    expect(videos).to_be_enabled()
    b=page.locator("#web-media-oneclick-panel")
    expect(b).to_contain_text("本页视频下载")
    expect(b).to_contain_text("已完成 3");expect(b).to_contain_text("站内触发 2");expect(b).to_contain_text("失败 1")
    assert page.evaluate("fetchCalls===0")
    assert page.evaluate("calls.every(r=>r.mode==='browser' && !r.onprogress && r.saveAs===false)")
    urls=page.evaluate("calls.map(r=>r.url)")
    assert set(urls)=={"https://www.ssm.fun/video.mp4","https://www.ssm.fun/untyped-id","https://www.ssm.fun/movie.mov","https://cdn.ssm.fun/direct.mp4"}
    page.goto("https://example.test/topic/fixture/")
    page.add_script_tag(path=str(SRC))
    expect(page.locator("#web-media-oneclick-panel")).to_have_count(0)
    browser.close()
    print("PASS: video-only controls, forum-only scope, no image downloads/fetch, direct and native video behavior")


