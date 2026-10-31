import argparse

import pytest

from coordinator import agents, cli, herdr, system, web
from coordinator.effort import HARNESS_TOKEN, Effort
from test_core import dirs  # noqa: F401
from test_page import live, snap


@pytest.fixture
def page(dirs, monkeypatch):  # noqa: F811
    state = {"live": []}
    monkeypatch.setattr(herdr, "snapshot", lambda: snap(*state["live"]))
    monkeypatch.setattr(herdr, "space_names", lambda s: {})
    monkeypatch.setattr(herdr, "agent_by_pane", lambda p: next((a for a in state["live"] if a["pane_id"] == p), None))
    monkeypatch.setattr(system, "overwatch_pane", lambda s: None)
    monkeypatch.setattr(web, "tailscale_name", lambda: None)
    return state


def harness_page() -> dict:
    return next(e for e in web.overview() if e["kind"] == "harness")


def test_the_harness_page_is_there_before_any_harness_agent_runs(page):
    e = harness_page()
    assert e["slug"] == "harness" and e["coordinator"] == web.NO_AGENT and e["agents"] == [] and e["form"] == HARNESS_TOKEN
    html = web.render(web.overview(), "csrf")
    side = html[html.index("<aside"):html.index("</aside>")]
    assert side.index("Maintenance") < side.index("Harness") < side.index('href="#b-h-harness"') and 'id="b-h-harness"' in html
    assert "Harness Agent" in html and "Skills and config, changed or audited by the Harness Agent" in html


def test_the_harness_page_shows_its_agent_chip_report_hold_decisions_and_activity(page, capsys):
    work = Effort.harness()
    work.enlist("harness-skills", pane_id="w5:p1", cwd="/wt", role="harness", session="s-h")
    page["live"] = [live("w5:p1", "working", "s-h", "/wt")]
    flag = argparse.Namespace(effort=HARNESS_TOKEN, link=None, fact=None, drop=None)
    cli.cmd_report_set(argparse.Namespace(**vars(flag), state="working", summary="Adding the serve skill.", short="Adding serve"))
    e = harness_page()
    assert e["coordinator"] == "working" and [a["name"] for a in e["agents"]] == ["harness-skills"]
    assert web.chip_text(e["coordinator"], web.reported(e)) == "Working: Adding serve"
    cli.cmd_hold(argparse.Namespace(effort=HARNESS_TOKEN, reason="waiting for Sean on the plugin", clear=False))
    work.add_pending(agent="harness-skills", repo="coordinator", context="Adopt the personal plugin?", choices=["Adopt", "Remove"], thread=[])
    capsys.readouterr()
    e = harness_page()
    assert e["hold"].startswith("waiting") and web.chip_text(e["coordinator"], web.reported(e)) == "Working: Waiting on Sean"
    html = web._effort_view(e, "csrf")
    assert "Adopt the personal plugin?" in html and f'name="effort" value="{HARNESS_TOKEN}"' in html
    assert "Status Report" in html and "Hold by the Harness Agent" in html and "Adding the serve skill." in html
    assert any("Hold" in text for _, text in e["activity"])


def test_seans_answer_goes_straight_to_the_running_harness_agent(page, monkeypatch):
    Effort.create("harness", "default")  # an Effort that happens to share the name stays separate
    work = Effort.harness()
    work.enlist("harness-skills", pane_id="w5:p1", cwd="/wt", role="harness", session="s-h")
    work.add_pending(agent="harness-skills", repo="coordinator", context="Adopt the personal plugin?", choices=["Adopt", "Remove"], thread=[])
    sent = []
    monkeypatch.setattr(agents, "send", lambda pane, text: sent.append((pane, text)) or {"sent": True})
    assert web.page_effort(HARNESS_TOKEN).dir == work.dir and web.page_effort("harness").dir == Effort("harness").dir
    assert web.answer(HARNESS_TOKEN, "q1", "Adopt") == "no Harness Agent running; it will see the answer on the Harness page when one starts"
    page["live"] = [live("w5:p1", "idle", "s-h", "/wt")]
    web.answer(HARNESS_TOKEN, "q1", "Adopt it")
    assert sent == [("w5:p1", sent[0][1])] and sent[0][1].startswith("WEB>HARNESS: q1: Adopt it")
    assert [m["text"] for m in work.pending["q1"]["thread"]] == ["Adopt", "Adopt it"]
    assert not Effort("harness").pending
