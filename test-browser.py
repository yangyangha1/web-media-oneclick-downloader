"""Synthetic fixture. No external media is read or downloaded."""
from pathlib import Path
import re
from playwright.sync_api import sync_playwright, expect
SRC=Path(__file__).with_name("web-media-oneclick.user.js")
HTML="""<!doctype html><meta charset=utf-8><style>img,video{width:100px;height:100px}</style>
<a href="/original.png"><img src="/thumb.jpg" width="100" height="100"></a>
<img src="/plain.jpg" width="100" height="100">
<img src="/plain.jpg" width="100" height="100">
<img src="/ignored.png" hidden>
<img data-src="/lazy.webp" width="100" height="100">
<img data-fileid="42" src="/placeholder.png" data-src="/forum-original.jpg" width="100" height="100">
<img src="data:image/png;base64,AAAA" width="100" height="100">
<video preload="none" src="/video.mp4"></video>
<video preload="none"><source src="/untyped-id" type="video/webm"></video>
<video preload="none" src="/stream.m3u8"></video>
<video class="ipsEmbeddedVideo" preload="none"><source data-video-src="https://media.example.test/forum.mp4" type="video/mp4"><a class="ipsAttachLink" href="/applications/core/interface/file/attachment.php?id=3&amp;key=test">forum.mp4</a></video>
<video class="ipsEmbeddedVideo" preload="none"><source data-video-src="https://media.example.test/forum.mp4" type="video/mp4"><a class="ipsAttachLink" href="/applications/core/interface/file/attachment.php?id=3&amp;key=test">forum.mp4</a></video>
<video preload="none"><source data-video-src="https://media.example.test/direct.mp4" type="video/mp4"></video>
<a href="/movie.mov">video</a>
<a id="native" href="/attachment?id=42" download="attachment.mp4">explicit attachment</a>
<a href="/unapproved?id=43">mystery.mp4</a>"""
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel="chrome",headless=True)
    page=browser.new_page()
    def route(r):
        if r.request.url=="https://example.test/page": r.fulfill(content_type="text/html",body=HTML)
        else: r.fulfill(status=404,content_type="text/plain",body="synthetic")
    page.route("**/*",route)
    page.goto("https://example.test/page")
    page.evaluate("""() => {
      window.calls=[];window.nativeCalls=0;
      window.GM_info={downloadMode:'browser'};
      window.GM_download=req=>{calls.push(req); if(req.url.endsWith('movie.mov')) req.onerror({error:'not_succeeded',details:'Invalid filename'});
        else req.onload();};
      window.GM_registerMenuCommand=()=>{};
      document.querySelector('#native').addEventListener('click',e=>{e.preventDefault();nativeCalls++});
      document.querySelectorAll('.ipsAttachLink').forEach(a=>a.addEventListener('click', e=>{e.preventDefault();nativeCalls++}));
    }""")
    page.add_script_tag(path=str(SRC))
    assert page.evaluate("calls.length") == 0
    page.get_by_role("button",name="下载本页媒体").click()
    page.wait_for_function("calls.length === 8 && nativeCalls === 2")
    b=page.locator("#web-media-oneclick-panel")
    expect(b).to_contain_text("共 10 项")
    expect(b).to_contain_text("已完成 7")
    expect(b).to_contain_text("站内触发 2")
    expect(b).to_contain_text("失败 1")
    expect(b).to_contain_text("not_succeeded: Invalid filename")
    expect(b).to_contain_text("没有可确认的直接视频文件")
    assert page.evaluate("calls.every(r=>r.mode==='browser' && !r.onprogress && r.saveAs===false)")
    urls=page.evaluate("calls.map(r=>r.url)")
    assert len(urls)==len(set(urls))
    assert "https://example.test/original.png" in urls
    assert "https://example.test/thumb.jpg" not in urls
    assert "https://example.test/stream.m3u8" not in urls
    assert "https://example.test/unapproved?id=43" not in urls
    assert "https://example.test/ignored.png" not in urls
    assert "https://example.test/forum-original.jpg" in urls
    assert "https://example.test/placeholder.png" not in urls
    assert "https://media.example.test/forum.mp4" not in urls
    assert "https://media.example.test/direct.mp4" in urls
    names=page.evaluate("calls.map(r=>r.name)")
    assert all(re.search(r"-\d{3}\.(png|jpg|webp|mp4|webm|mov)$",n) for n in names),names
    browser.close()
    print("PASS: user-click only, visible media, original links, deduplication, browser handoff, explicit native attachment, error details, skipped unsupported media")
