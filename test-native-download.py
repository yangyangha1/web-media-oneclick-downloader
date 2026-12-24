"""Harmless local fixtures; real browser download events and saved bytes."""
import sys, tempfile, time, threading
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright
HTML=b'''<!doctype html><style>video{width:180px;height:100px}</style><div class="cPost_contentWrap"><div class="ipsType_richText">
<video class="ipsEmbeddedVideo" preload="none"><source data-video-src="/sample-a.mp4" type="video/mp4"><a class="ipsAttachLink" href="/applications/core/interface/file/attachment.php?id=1">sample-a.mp4</a></video>
<video class="ipsEmbeddedVideo" preload="none"><source data-video-src="/sample-b.mp4" type="video/mp4"><a class="ipsAttachLink" href="/applications/core/interface/file/attachment.php?id=2">sample-b.mp4</a></video>
<video class="ipsEmbeddedVideo" preload="none"><source data-video-src="/sample-a.mp4" type="video/mp4"><a class="ipsAttachLink" href="/applications/core/interface/file/attachment.php?id=1">sample-a.mp4</a></video>
</div></div>'''
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def do_GET(self):
        if self.path=="/topic/fixture/":
            self.send_response(200);self.send_header("Content-Type","text/html");self.send_header("Content-Length",str(len(HTML)));self.end_headers();self.wfile.write(HTML)
        elif self.path.startswith("/applications/core/interface/file/attachment.php?id="):
            id=self.path.split("id=")[-1]
            if id not in ("1","2"): self.send_error(404);return
            self.server.requests_seen.append(id)
            time.sleep(1.2 if id=="1" else 0.2)
            payload=("synthetic file "+id).encode()
            try:
                self.send_response(200);self.send_header("Content-Type","application/octet-stream");self.send_header("Content-Disposition",f'attachment; filename="fixture-{id}.mp4"');self.send_header("Content-Length",str(len(payload)));self.end_headers();self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError): pass
        else: self.send_error(404)
def trial(browser, path, server):
    ctx=browser.new_context(accept_downloads=True)
    page=ctx.new_page(); downloads=[]; server.requests_seen.clear()
    page.on("download",lambda d:downloads.append(d))
    page.goto(f"http://127.0.0.1:{server.server_port}/topic/fixture/")
    content=Path(path).read_text().replace("['www.ssm.fun','ssm.fun'].includes(location.hostname)","['127.0.0.1'].includes(location.hostname)")
    page.add_script_tag(content=content)
    page.get_by_role("button",name="下载视频").click()
    page.wait_for_timeout(5500)
    received=[]
    with tempfile.TemporaryDirectory() as tmp:
        for i,d in enumerate(downloads):
            f=Path(tmp)/str(i)
            try:
                d.save_as(f);received.append((d.suggested_filename,f.read_text()))
            except Exception as exc: print("save failed",str(exc)[:100])
    print(path,"requests",server.requests_seen,"received",received)
    ctx.close()
    return received
server=ThreadingHTTPServer(("127.0.0.1",0),Handler);server.requests_seen=[]
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
    with sync_playwright() as p:
        b=p.chromium.launch(channel="chrome",headless=True)
        if Path("old.js").exists():trial(b,"old.js",server)
        actual=trial(b,"web-media-oneclick.user.js",server)
        b.close()
        assert set(actual)=={("fixture-1.mp4","synthetic file 1"),("fixture-2.mp4","synthetic file 2")},actual
        print("PASS real Chrome download events and both saved fixture files")
finally:
    server.shutdown()

