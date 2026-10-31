import json
import os
import re
import subprocess
from pathlib import Path

import pytest

from coordinator import issues, web
from coordinator.effort import Effort
from test_web import site  # noqa: F401

CHROME = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
WORD = "claude-attribution-" + "x" * 160
URL = "https://github.com/seanodell/coordinator/pull/1234/files?diff=split&w=1#diff-" + "a" * 120
CODE = "`mise run coord -- --maintenance follow-ups resolve q5 --answer " + "y" * 120 + "`"
LONG = f"{WORD} {URL} {CODE}"

# Shows every view at once (the drawer open too), then lists each element whose box or text runs past the viewport.
CHECK = """(function(){
var app=document.getElementById('app');if(app)app.classList.add('open');
document.querySelectorAll('main>section,#s-efforts>.block,#s-plans>.block').forEach(function(e){e.style.display='block'});
var W=document.documentElement.clientWidth,bad=[];
function name(el){var b=el.closest('.block');return el.tagName.toLowerCase()+'.'+el.className+' in '+(b?b.id:'page')}
document.querySelectorAll('body *').forEach(function(el){
var s=getComputedStyle(el),r=el.getBoundingClientRect();if(s.display==='none'||!r.width)return;
if(!el.closest('aside')&&r.right>W+1)bad.push(name(el)+' ends at '+Math.round(r.right));
if(s.overflowX==='visible'&&s.display!=='inline'&&el.scrollWidth>el.clientWidth+1)bad.push(name(el)+' content '+el.scrollWidth+' > '+el.clientWidth)});
if(document.documentElement.scrollWidth>W)bad.push('page scrolls sideways: '+document.documentElement.scrollWidth);
return {width:W,bad:bad}})()"""


def laid_out(url: str, profile: Path, width: int = 390) -> dict | None:
    # Headless windows are at least 500px wide, so the phone viewport is set through the DevTools protocol on fds 3 and 4.
    to_chrome, from_chrome = os.pipe(), os.pipe()

    def fds():
        # Copied high first, so placing one end on 3 never overwrites the other.
        read, write = os.dup(to_chrome[0]), os.dup(from_chrome[1])
        os.dup2(read, 3)
        os.dup2(write, 4)

    proc = subprocess.Popen([str(CHROME), "--headless", "--disable-gpu", f"--user-data-dir={profile}", "--remote-debugging-pipe", "about:blank"],
                            preexec_fn=fds, pass_fds=(3, 4), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    os.close(to_chrome[0])
    os.close(from_chrome[1])
    reader, buffer, ids = os.fdopen(from_chrome[0], "rb"), b"", iter(range(1, 100))

    def message():
        nonlocal buffer
        while b"\0" not in buffer:
            chunk = reader.read1(65536)
            if not chunk:
                return None
            buffer += chunk
        raw, buffer = buffer.split(b"\0", 1)
        return json.loads(raw)

    def call(method, session=None, until=None, **params):
        mid = next(ids)
        os.write(to_chrome[1], json.dumps({"id": mid, "method": method, "params": params, **({"sessionId": session} if session else {})}).encode() + b"\0")
        result = None
        while (m := message()) is not None:
            if m.get("id") == mid:
                result = m.get("result", {})
            if result is not None and (until is None or m.get("method") == until or until == "seen"):
                return result
            if until and m.get("method") == until:
                until = "seen"
        return None

    try:
        target = call("Target.createTarget", url="about:blank")
        session = target and call("Target.attachToTarget", targetId=target["targetId"], flatten=True)["sessionId"]
        if not session:
            return None
        call("Emulation.setDeviceMetricsOverride", session, width=width, height=900, deviceScaleFactor=1, mobile=True)
        call("Page.enable", session)
        if call("Page.navigate", session, until="Page.loadEventFired", url=url) is None:
            return None
        found = call("Runtime.evaluate", session, expression=CHECK, returnByValue=True)
        return found and found["result"].get("value")
    finally:
        os.close(to_chrome[1])
        proc.kill()
        proc.wait()
        reader.close()


def plan():
    return {
        "slug": "follow-ups", "title": "Follow-ups " + WORD, "status": "approved", "problem": LONG, "behavior": LONG, "approach": LONG,
        "limitations": [LONG], "details": [LONG], "designs": [{"title": WORD, "url": URL}],
        "pieces": [{"id": "p2", "title": WORD, "kind": "system", "delivers": LONG}],
        "questions": [{"id": "q1", "text": LONG, "answer": LONG}], "lessons": [{"text": LONG}],
    }


@pytest.mark.skipif(not CHROME.exists(), reason="needs Google Chrome to lay the page out")
def test_no_block_overflows_a_390px_phone(site, tmp_path, monkeypatch):  # noqa: F811
    effort = Effort.create("claude-attribution", "default")
    effort.update_settings(hold={"reason": LONG, "at": "2026-10-31T10:00:00+00:00"})
    effort.enlist("conv-" + "p" * 60, repo="/r/" + WORD)
    effort.add_pending(agent="conv-pages", repo=WORD, about=LONG, context=LONG, change=LONG, choices=[WORD, "Wait"], thread=[])
    effort.add_to_thread("q1", "coordinator", LONG)
    effort.add_pending(agent=None, repo=None, about=WORD, context=LONG, choices=[LONG], thread=[], background=LONG)
    effort.report("working", LONG, [{"label": WORD, "url": URL}, {"label": WORD + "-fact", "value": LONG}], [], short=WORD)
    effort.log("hold", reason=LONG)
    monkeypatch.setattr(web, "plan_data", lambda: [("follow-ups", plan())])
    monkeypatch.setattr(issues, "issues", lambda repo=None: [{"id": "i1", "repo": WORD, "title": LONG, "details": LONG, "at": "2026-10-31", "status": "open", "pr": WORD}])

    page = tmp_path / "page.html"
    page.write_text(web.render(web.overview(), "c" * 64))
    # Chrome sometimes crashes on start; a few tries tell that apart from a page that cannot be laid out at all.
    found = next((f for i in range(4) if (f := laid_out(page.as_uri(), tmp_path / f"chrome{i}"))), None)
    if not found:
        pytest.skip("Chrome could not lay the page out; it cannot run inside a command sandbox")
    assert found["width"] == 390
    assert found["bad"] == [], "\n".join(found["bad"])


def test_the_page_css_lets_every_text_wrap():
    # Runs where Chrome cannot: text wraps anywhere, no fixed width is wider than a phone, and nowrap only ever clips with an ellipsis.
    css = web.STYLE
    assert re.search(r"body\{[^}]*overflow-wrap:anywhere", css)
    assert all(int(w) <= 358 for w in re.findall(r"(?<![-\w])width:(\d+)px", css))
    assert all("text-overflow:ellipsis" in rule for rule in re.findall(r"\{[^}]*white-space:nowrap[^}]*\}", css))
