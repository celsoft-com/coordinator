import argparse
import json

from coordinator import cli, holds, identity, messages, web
from coordinator.effort import ARCHITECT_AGENT, ARCHITECT_TOKEN, Effort
from test_core import dirs  # noqa: F401
from test_harness import page  # noqa: F401
from test_page import live


def architect_page() -> dict:
    return next(e for e in web.overview() if e["kind"] == "architect")


def test_the_architect_page_is_there_before_the_architect_runs(page):  # noqa: F811
    e = architect_page()
    assert e["slug"] == "architect" and e["coordinator"] == web.NO_AGENT and e["agents"] == [] and e["form"] == ARCHITECT_TOKEN
    html = web.render(web.overview(), "csrf")
    side = html[html.index("<aside"):html.index("</aside>")]
    assert side.index("Harness") < side.index('<div class="label">Architect</div>') < side.index('href="#b-a-architect"') and 'id="b-a-architect"' in html
    assert "the Architect owns the Design Document and reviews every Plan" in html
    assert web.chip_text(e["coordinator"], web.reported(e)) == "no agent"


def test_the_architect_page_shows_its_chip_report_hold_decisions_and_activity(page, capsys):  # noqa: F811
    work = Effort.architect()
    work.enlist("architect-review-x", pane_id="w6:p2", cwd="/main", role="architect", session="s-r")
    work.enlist(ARCHITECT_AGENT, pane_id="w6:p1", cwd="/main", role="architect", session="s-a")
    page["live"] = [live("w6:p2", "working", "s-r", "/main"), live("w6:p1", "idle", "s-a", "/main")]
    flag = argparse.Namespace(effort=ARCHITECT_TOKEN, link=None, fact=None, drop=None)
    cli.cmd_report_set(argparse.Namespace(**vars(flag), state="working", summary="Drafting the Design Document.", short="Drafting design"))
    assert json.loads(capsys.readouterr().out)["link"].endswith("#b-a-architect")
    e = architect_page()
    # The chip is the long Session's pane, not the review Session that happens to be working.
    assert e["coordinator"] == "idle" and web.chip_text(e["coordinator"], web.reported(e)) == "idle: Drafting design"
    assert sorted(a["name"] for a in e["agents"]) == ["architect", "architect-review-x"]
    cli.cmd_hold(argparse.Namespace(effort=ARCHITECT_TOKEN, reason="waiting for the bus repair", clear=False))
    capsys.readouterr()
    assert web.chip_text(architect_page()["coordinator"], web.reported(architect_page())) == "idle: Holding"
    work.add_pending(agent=ARCHITECT_AGENT, repo="coordinator", context="Split the core server first?", choices=["Yes", "No"], thread=[], background="b")
    e = architect_page()
    assert web.chip_text(e["coordinator"], web.reported(e)) == "idle: Waiting on Sean"
    html = web._effort_view(e, "csrf")
    assert "Split the core server first?" in html and f'name="effort" value="{ARCHITECT_TOKEN}"' in html
    assert "Status Report by the Architect" in html and "Hold by the Architect" in html and "Drafting the Design Document." in html
    assert any("Hold" in text for _, text in e["activity"])
    steps = web.next_blocks(web.overview(), "csrf")
    assert any('href="#b-a-architect">Architect</a>' in block for _, block in steps)


def test_without_the_long_session_the_chip_is_a_running_architect_session(page):  # noqa: F811
    Effort.architect().enlist("architect-review-x", pane_id="w6:p2", cwd="/main", role="architect", session="s-r")
    page["live"] = [live("w6:p2", "working", "s-r", "/main")]
    assert architect_page()["coordinator"] == "working"


def test_seans_answer_goes_straight_to_the_architect(page, monkeypatch):  # noqa: F811
    work = Effort.architect()
    work.enlist("architect-review-x", pane_id="w6:p2", cwd="/main", role="architect", session="s-r")
    work.enlist(ARCHITECT_AGENT, pane_id="w6:p1", cwd="/main", role="architect", session="s-a")
    work.add_pending(agent=ARCHITECT_AGENT, repo="coordinator", context="Split the core server first?", choices=["Yes", "No"], thread=[], background="b")
    sent = []
    monkeypatch.setattr(messages, "send", lambda to, text, sean=False: sent.append((to, text)) or {"sent": 1, "to": to})
    assert web.page_effort(ARCHITECT_TOKEN).dir == work.dir and web.page_effort("architect") is None
    assert web.answer(ARCHITECT_TOKEN, "q1", "Yes") == "no Architect running; it will see the answer on the Architect page when one starts"
    page["live"] = [live("w6:p2", "working", "s-r", "/main"), live("w6:p1", "idle", "s-a", "/main")]
    web.answer(ARCHITECT_TOKEN, "q1", "Yes, first")
    assert sent[0][0] == ARCHITECT_AGENT and sent[0][1].startswith("WEB>ARCHITECT: q1: Yes, first") and "mcp__bus__resolve" in sent[0][1]
    assert [m["text"] for m in work.pending["q1"]["thread"]] == ["Yes", "Yes, first"]


def test_the_architect_page_is_its_own_effort_token(dirs):  # noqa: F811
    page = Effort.architect()
    assert page.token == ARCHITECT_TOKEN and Effort.current(ARCHITECT_TOKEN).dir == page.dir
    assert identity.lead_of(page) == "overwatch" and ["architect"] in [e.key for e in Effort.every()]
    assert holds.effort_settings({"architect": {"settings": {"paused": {"at": "x"}}}}, ARCHITECT_TOKEN) == {"paused": {"at": "x"}}
