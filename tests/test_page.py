import argparse
import json
from datetime import datetime, timedelta, timezone

from coordinator import activity, agents, cli, heartbeat, herdr, plans, system, throttle, web
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401


def snap(*agents_):
    return {"agents": list(agents_), "workspaces": [], "tabs": [], "panes": []}


def live(pane, status, session="s1", cwd="/w"):
    return {"pane_id": pane, "agent_status": status, "agent_session": {"value": session}, "cwd": cwd}


def test_activity_reads_like_sentences_and_drops_bookkeeping():
    journal = [
        {"at": "2026-10-31T10:00:00+00:00", "event": "enlisted", "agent": "conv-pages", "role": "dev"},
        {"at": "2026-10-31T10:05:00+00:00", "event": "keys", "agent": "conv-pages", "keys": ["Enter"]},
        {"at": "2026-10-31T10:06:00+00:00", "event": "watch", "line": 'agent=conv-pages approved="Bash: npm test"'},
        {"at": "2026-10-31T10:07:00+00:00", "event": "watch", "line": 'agent=conv-pages status=done said="ok"'},
        {"at": "2026-10-31T10:08:00+00:00", "event": "thread", "id": "q1", "sender": "sean", "text": "Push it"},
        {"at": "2026-10-31T10:09:00+00:00", "event": "hold", "reason": "waiting for the Throttle"},
    ]
    resolved = [{"id": "q1", "at": "2026-10-31T09:00:00+00:00", "resolved": "2026-10-31T10:10:00+00:00", "outcome": "pushed"}]
    lines = [text for _, text in activity.lines(journal, resolved)]
    assert lines == ["Settled q1: pushed", "Hold: waiting for the Throttle", "Sean answered q1: Push it", "Approved a permission prompt for conv-pages", "conv-pages joined"]


def test_effort_state_is_computed_and_only_final_states_and_holds_come_from_the_coordinator():
    base = {"pending": {}, "report": {"state": "working"}}
    assert web.effort_state({**base, "working": False}) == "idle"
    assert web.effort_state({**base, "working": True}) == "working"
    assert web.effort_state({**base, "pending": {"q1": {"thread": []}}}) == "blocked"
    assert web.effort_state({**base, "hold": "x", "working": True}) == "hold"
    assert web.effort_state({**base, "report": {"state": "done"}, "hold": "x"}) == "done"


def test_health_and_agent_cards_are_computed_from_herdr_heartbeats_and_history(dirs, tmp_path, monkeypatch):  # noqa: F811
    effort = Effort.create("conv", "default")
    effort.update_settings(coordinator_pane="w1:p2")
    effort.enlist("conv-pages", pane_id="w2:p3", cwd="/w", role="dev", session="s1")
    transcript = tmp_path / "projects" / "-w" / "s1.jsonl"
    transcript.parent.mkdir(parents=True)
    started = (datetime.now(timezone.utc) - timedelta(hours=3, minutes=5)).isoformat().replace("+00:00", "Z")
    transcript.write_text(json.dumps({"type": "user", "timestamp": started}) + "\n")
    monkeypatch.setattr(agents, "PROJECTS", tmp_path / "projects")
    state = snap(live("w0:p1", "idle", "s-ow"), live("w1:p2", "idle", "s-coord"), live("w2:p3", "working"))
    monkeypatch.setattr(herdr, "snapshot", lambda: state)
    monkeypatch.setattr(herdr, "space_names", lambda s: {"w2:p3": "cc/pages"})
    monkeypatch.setattr(system, "overwatch_pane", lambda s: "w0:p1")
    heartbeat.beat("overwatch")
    heartbeat.beat("watch-conv")
    throttle.append({"at": throttle.now(), "machine": {"pressure": "warn", "free_percent": 29, "swap_used_mb": 1126.4, "load": [3.2, 2, 1], "memory_mb": 8192, "cores": 8, "disk_total_mb": 204800, "disk_free_mb": 102400},
                     "agents": [{"pane": "w2:p3", "rss_mb": 1536.0}, {"pane": "w1:p2", "rss_mb": 300.0}], "top": []})
    h = web.health()
    assert {k: v for k, v in h.items() if k not in ("limits", "level")} == {"overwatcher": "running", "watchers": (2, 3), "memory_used": 71, "swap_gb": 1.1, "load": 3.2, "pressure": "warn"}
    assert h["limits"]["soft"] == {"pressure": "warn", "available": 1.2, "swap": 4.0, "disk_free": 20.0}
    (e,) = web.overview()
    assert e["working"] and web.effort_state(e) == "working" and e["coordinator_facts"] == {"memory": "300 MB"}
    (card,) = e["agents"]
    assert (card["status"], card["memory"], card["age"], card["space"]) == ("working", "1.5 GB", "3h5m", "cc/pages")
    html = web._effort_view(e, "csrf") + web._health(h)
    assert "1.5 GB · 3h5m old" in html and "71% · warn" in html and "2/3" in html
    assert "Soft at warn pressure, 1.2 GB free, 4.0 GB swap, 20 GB disk" in html and "Hard at critical pressure, 0.4 GB free, 6.0 GB swap" in html


def test_the_maintainer_keeps_maintenance_efforts_like_a_coordinator(dirs, monkeypatch, capsys):  # noqa: F811
    own = Effort.overwatch()
    own.enlist("maintainer", pane_id="w0:p9", cwd="/m", role="maintainer", session="s-m")
    monkeypatch.setattr(herdr, "snapshot", lambda: snap(live("w0:p9", "working", "s-m", "/m")))
    monkeypatch.setattr(herdr, "space_names", lambda s: {})
    monkeypatch.setattr(system, "overwatch_pane", lambda s: None)
    monkeypatch.setattr(web, "tailscale_name", lambda: None)
    for fields in ({"state": "working", "summary": "History is recording."}, ):
        cli.cmd_report_set(argparse.Namespace(effort="maintenance:throttle", link=None, fact=None, drop=None, **fields))
    cli.cmd_hold(argparse.Namespace(effort="maintenance:throttle", reason="waiting for Sean to approve limits", clear=False))
    capsys.readouterr()
    work = Effort.maintenance("throttle")
    assert work.reports(1)[0]["summary"] == "History is recording." and work.settings["hold"]["reason"].startswith("waiting")
    (e,) = web.overview()
    assert e["kind"] == "maintenance" and [a["name"] for a in e["agents"]] == ["maintainer"] and web.effort_state(e) == "hold"
    page = web.render(web.overview(), "csrf")
    side = page[page.index("<aside"):page.index("</aside>")]
    assert side.index("Efforts") < side.index("Maintenance") < side.index('href="#b-m-throttle"') and 'id="b-m-throttle"' in page
    assert "Maintenance Effort: system work by the Maintainer" in page and "History is recording." in page


def test_routing_a_system_piece_opens_its_maintenance_effort(dirs, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(plans, "PLANS", tmp_path / "plans")
    monkeypatch.setattr(web, "tailscale_name", lambda: None)
    plans.create("throttle", "Protect the Mac")
    plan = plans.read("throttle")
    plan.update(problem="p", behavior="b", approach="a", pieces=[{"id": "p1", "title": "History", "kind": "system", "delivers": "a timeline"}])
    plans.write("throttle", plan)
    plans.handoff("throttle")
    sent = []
    monkeypatch.setattr(cli, "revive", lambda effort, name: None)
    monkeypatch.setattr(agents, "send", lambda target, text, hold=0: sent.append(text) or {"told": text})
    cli.cmd_plan(argparse.Namespace(action="route", slug="throttle", piece="p1", to="maintainer"))
    assert "Effort.maintenance" not in sent[0] and "--maintenance throttle report set" in sent[0]
    assert Effort.maintenance_all() == ["throttle"] and Effort.maintenance("throttle").journal(1)[0]["event"] == "routed"


def test_efforts_and_plans_link_both_ways_and_unrouted_plans_show_in_design(dirs, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(plans, "PLANS", tmp_path / "plans")
    monkeypatch.setattr(web, "tailscale_name", lambda: None)
    monkeypatch.setattr(herdr, "snapshot", lambda: snap())
    monkeypatch.setattr(herdr, "space_names", lambda s: {})
    monkeypatch.setattr(system, "overwatch_pane", lambda s: None)
    monkeypatch.setattr(cli, "revive", lambda effort, name: None)
    monkeypatch.setattr(agents, "send", lambda target, text, hold=0: {"told": text})
    monkeypatch.setattr(system, "tell_coordinator", lambda slug, text: {"told": text})
    for slug, title in (("throttle", "Protect the Mac"), ("idea", "A new idea")):
        plans.create(slug, title)
    plan = plans.read("throttle")
    plan.update(problem="p", behavior="b", approach="a", pieces=[
        {"id": "p1", "title": "History", "kind": "system", "delivers": "x"},
        {"id": "p2", "title": "Agent", "kind": "repo", "repo": "dotfiles", "delivers": "y"}])
    plans.write("throttle", plan)
    plans.handoff("throttle")
    Effort.create("ops", "default")
    for piece, to in (("p1", "maintainer"), ("p2", "ops")):
        cli.cmd_plan(argparse.Namespace(action="route", slug="throttle", piece=piece, to=to))
    assert Effort("ops").settings["plans"] == ["throttle"] and Effort.maintenance("throttle").settings["plans"] == ["throttle"]
    page = web.render(web.overview(), "csrf")
    side = page[page.index("<aside"):page.index("</aside>")]
    assert "In design" in side and 'href="#b-p-idea"' in side and 'href="#b-p-throttle"' not in side
    ops = page[page.index('id="b-e-ops"'):]
    assert ops.index("From Plan") < ops.index('<a href="#b-p-throttle">Protect the Mac</a>')
    built = page[page.index('id="b-p-throttle"'):]
    assert built.index("Being built in") < built.index('href="#b-m-throttle"') < built.index('href="#b-e-ops"')
    assert "In design: not routed" in page[page.index('id="b-p-idea"'):]
