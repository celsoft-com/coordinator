import re

import chrome
from coordinator import bus, issues, plans, reporting, throttle, web
from coordinator.effort import Effort
from test_web import site  # noqa: F401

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


def plan():
    return {
        "slug": "follow-ups", "title": "Follow-ups " + WORD, "status": "approved", "problem": LONG, "behavior": LONG, "approach": LONG,
        "limitations": [LONG], "details": [LONG], "designs": [{"title": WORD, "url": URL}],
        "pieces": [{"id": "p2", "title": WORD, "kind": "system", "delivers": LONG}],
        "questions": [{"id": "q1", "text": LONG, "answer": LONG}], "lessons": [{"text": LONG}],
    }


def test_no_block_overflows_a_390px_phone(site, tmp_path, monkeypatch):  # noqa: F811
    page = tmp_path / "page.html"
    effort = Effort.create("claude-attribution", "default")
    effort.update_settings(hold={"reason": LONG, "at": "2026-10-31T10:00:00+00:00"})
    effort.enlist("conv-" + "p" * 60, repo="/r/" + WORD)
    effort.add_pending(agent="conv-pages", repo=WORD, about=LONG, context=LONG, change=LONG, choices=[WORD, "Wait"], thread=[], background="b")
    effort.add_to_thread("q1", "coordinator", LONG)
    effort.add_pending(agent=None, repo=None, about=WORD, context=LONG, choices=[LONG], thread=[], background=LONG)
    effort.report("working", LONG, [{"label": WORD, "url": URL}, {"label": WORD + "-fact", "value": LONG}], [], short=WORD)
    effort.log("hold", reason=LONG)
    # A done page from before the rule, with what it rests on and what is still open beside its state.
    done = Effort.open_maintenance("follow-ups")
    done.log("landed", piece=WORD, commit="abc")
    done.report("done", LONG, [{"label": WORD, "url": URL}], [])
    bus.write([*done.key, "pending", "q9"], {"about": LONG, "thread": []})
    done.update_settings(hold={"reason": LONG, "at": "2026-10-31T10:00:00+00:00"})
    monkeypatch.setattr(plans, "all_slugs", lambda: ["follow-ups"])
    monkeypatch.setattr(reporting, "committed", lambda slug: ())
    monkeypatch.setattr(plans, "read", lambda slug: plan())
    monkeypatch.setattr(web, "plan_data", lambda: [("follow-ups", plan())])
    monkeypatch.setattr(issues, "issues", lambda repo=None: [{"id": "i1", "repo": WORD, "title": LONG, "details": LONG, "at": "2026-10-31", "status": "open", "pr": WORD}])

    # A sample past the Soft Limit with a load well over the cores, so every health bar and both marks are drawn.
    throttle.append({"at": throttle.now(), "machine": {"pressure": "warn", "free_percent": 12, "swap_used_mb": 9000, "load": [40.0, 2, 1], "memory_mb": 8192,
                                                       "cores": 8, "disk_total_mb": 204800, "disk_free_mb": 10240}, "agents": [], "top": []})
    assert 'class="gauge"' in web.render(web.overview(), "c" * 64)
    efforts = web.overview()
    assert next(e for e in efforts if e["slug"] == "follow-ups")["standing"]["open"]
    page.write_text(web.render(efforts, "c" * 64))
    with chrome.page(tmp_path) as tab:
        tab.viewport(390)
        assert tab.open(page.as_uri())
        found = tab.run(CHECK)
    assert found["width"] == 390
    assert found["bad"] == [], "\n".join(found["bad"])


def test_the_page_css_lets_every_text_wrap():
    # Runs where Chrome cannot: text wraps anywhere, no fixed width is wider than a phone, and nowrap only ever clips with an ellipsis.
    css = web.STYLE
    assert re.search(r"body\{[^}]*overflow-wrap:anywhere", css)
    assert all(int(w) <= 358 for w in re.findall(r"(?<![-\w])width:(\d+)px", css))
    assert all("text-overflow:ellipsis" in rule for rule in re.findall(r"\{[^}]*white-space:nowrap[^}]*\}", css))
