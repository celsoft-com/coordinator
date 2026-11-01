import argparse
import json
from datetime import datetime, timedelta, timezone

from coordinator import activity, agents, cli, heartbeat, herdr, limits, messages, plans, system, throttle, web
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


def test_a_chip_is_herdrs_state_then_the_leads_own_reported_status():
    base = {"slug": "conv", "kind": "effort", "pending": {}, "agents": [], "resolved": [], "activity": []}
    report = lambda state, **kw: {"state": state, "at": "2026-10-31T17:42:48+00:00", "summary": "s", "results": [], **kw}
    cases = [
        ({"coordinator": "idle"}, "s-idle", "idle"),
        ({"coordinator": "done", "report": report("done")}, "s-idle", "done: Complete"),
        ({"coordinator": "idle", "report": report("working"), "hold": "waiting for the crash protection", "hold_at": "2026-10-31T17:00:00+00:00"}, "s-idle", "idle: Holding"),
        ({"coordinator": "working", "report": report("working", short="Building p2")}, "s-work", "working: Building p2"),
        ({"coordinator": "working", "report": report("working")}, "s-work", "working: In progress"),
        ({"coordinator": "blocked", "report": report("blocked")}, "s-warn", "blocked: Waiting on Sean"),
        ({"coordinator": "idle", "report": report("abandoned")}, "s-idle", "idle: Abandoned"),
        ({"coordinator": web.NO_AGENT}, "s-none", "no agent"),
    ]
    for fields, colour, text in cases:
        e = {**base, **fields}
        assert f'<span class="pill {colour}">{text}</span>' in web._effort_view(e, "csrf"), text
        assert f'<span class="sub">{text}</span>' in web._nav([e], [], 0, 0), text
    held = web._effort_view({**base, **cases[2][0]}, "csrf")
    assert "Hold by the Coordinator, " in held and ": waiting for the crash protection" in held and "Status Report by the Coordinator, " in held
    assert web.CHIPS["done"] == web.CHIPS["idle"] and "Finished" not in held


def test_herdr_done_renders_exactly_like_idle_everywhere():
    base = {"slug": "conv", "kind": "effort", "pending": {}, "resolved": [], "activity": []}
    agent = lambda status: {"name": "w", "status": status, "doing": "", "reported": "Building p2"}
    pages = {s: web._effort_view({**base, "coordinator": s, "agents": [agent(s)]}, "csrf") for s in ("idle", "done")}
    navs = {s: web._nav([{**base, "coordinator": s, "agents": []}], [], 0, 0) for s in ("idle", "done")}
    healths = {s: web._health({"overwatcher": s, "watchers": (0, 0)}) for s in ("idle", "done")}
    for rendered in (pages, navs, healths):
        assert rendered["done"].replace("done", "idle") == rendered["idle"].replace("done", "idle")
        assert "Done" not in rendered["done"] and "Idle" not in rendered["idle"]
    assert '<span class="pill s-idle">done: Building p2</span>' in pages["done"]
    assert web.herdr_state("done") == ("done", web.herdr_state("idle")[1])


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
    from coordinator import context, identity
    identity.launch("conv-pages", "repo", "conv", "coord-conv", pane="w2:p3", cwd="/w")
    identity.claim("conv-pages", "s1")
    context.step(background=False)
    h = web.health()
    assert {k: v for k, v in h.items() if k not in ("limits", "level", "jobs", "gauges")} == {"overwatcher": "idle", "watchers": (2, 3), "memory_used": 71, "swap_gb": 1.1, "load": 3.2, "pressure": "warn"}
    assert h["limits"]["soft"] == {"pressure": "warn", "available": 1.2, "swap": 4.0, "disk_free": 20.0}
    (e,) = [x for x in web.overview() if x["kind"] not in ("harness", "architect")]
    assert e["coordinator"] == "idle" and e["coordinator_facts"] == {"memory": "300 MB"}
    (card,) = e["agents"]
    assert (card["status"], card["memory"], card["age"], card["space"]) == ("working", "1.5 GB", "3h5m", "cc/pages")
    html = web._effort_view(e, "csrf") + web._health(h)
    assert "1.5 GB · 3h5m old" in html and "71% · warn" in html and "2/3" in html
    assert "Pressure: Soft at warn, Hard at critical" in html and "Throttle level" in html
    assert "Soft at or below 1.2 GB · Hard at or below 0.4 GB" in html and "Soft at or above 4.0 GB · Hard at or above 6.0 GB" in html
    assert "Soft at or below 20.0 GB" in html and html.count('class="gauge"') == 4


def test_the_maintainer_keeps_maintenance_efforts_like_a_coordinator(dirs, monkeypatch, capsys):  # noqa: F811
    own = Effort.overwatch()
    own.enlist("maintainer", pane_id="w0:p9", cwd="/m", role="maintainer", session="s-m", focus="throttle p4")
    monkeypatch.setattr(herdr, "snapshot", lambda: snap(live("w0:p9", "working", "s-m", "/m")))
    monkeypatch.setattr(herdr, "space_names", lambda s: {})
    monkeypatch.setattr(system, "overwatch_pane", lambda s: None)
    monkeypatch.setattr(web, "tailscale_name", lambda: None)
    Effort.open_maintenance("throttle")
    for fields in ({"state": "working", "summary": "History is recording."}, ):
        cli.cmd_report_set(argparse.Namespace(effort="maintenance:throttle", link=None, fact=None, drop=None, **fields))
    cli.cmd_hold(argparse.Namespace(effort="maintenance:throttle", reason="waiting for Sean to approve limits", clear=False))
    capsys.readouterr()
    work = Effort.open_maintenance("throttle")
    assert work.reports(1)[0]["summary"] == "History is recording." and work.settings["hold"]["reason"].startswith("waiting")
    (e,) = [x for x in web.overview() if x["kind"] not in ("harness", "architect")]
    assert e["kind"] == "maintenance" and [a["name"] for a in e["agents"]] == ["maintainer"] and e["coordinator"] == "working" and e["hold"].startswith("waiting")
    page = web.render(web.overview(), "csrf")
    side = page[page.index("<aside"):page.index("</aside>")]
    assert side.index("Efforts") < side.index("Maintenance") < side.index('href="#b-m-throttle"') and 'id="b-m-throttle"' in page
    assert "Maintenance Effort: system work by the Maintainer" in page and "History is recording." in page


def test_routing_a_system_piece_opens_its_maintenance_effort(dirs, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(plans, "PLANS", tmp_path / "plans")
    monkeypatch.setattr(web, "tailscale_name", lambda: None)
    plans.create("throttle", "Protect the Mac")
    plan = plans.read("throttle")
    plan.update(problem="p", behavior="b", pieces=[{"id": "p1", "title": "History", "kind": "system", "delivers": "a timeline"}])
    plans.write("throttle", plan)
    plans.review("throttle", "accepted", "fits the design")
    plans.handoff("throttle")
    sent = []
    monkeypatch.setattr(cli, "revive", lambda effort, name: None)
    monkeypatch.setattr(messages, "send", lambda to, text, sean=False: sent.append(text) or {"sent": 1, "to": to})
    cli.cmd_plan(argparse.Namespace(action="route", slug="throttle", piece="p1", to="maintainer"))
    assert "Effort.maintenance" not in sent[0] and "`mcp__bus__report_set` and `mcp__bus__hold`, effort throttle" in sent[0]
    assert Effort.maintenance_all() == ["throttle"] and Effort.open_maintenance("throttle").journal(1)[0]["event"] == "routed"


def test_efforts_and_plans_link_both_ways_and_unrouted_plans_show_in_design(dirs, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(plans, "PLANS", tmp_path / "plans")
    monkeypatch.setattr(web, "tailscale_name", lambda: None)
    monkeypatch.setattr(herdr, "snapshot", lambda: snap())
    monkeypatch.setattr(herdr, "space_names", lambda s: {})
    monkeypatch.setattr(system, "overwatch_pane", lambda s: None)
    monkeypatch.setattr(cli, "revive", lambda effort, name: None)
    monkeypatch.setattr(messages, "send", lambda to, text, sean=False: {"sent": 1, "to": to})
    monkeypatch.setattr(system, "tell_coordinator", lambda slug, text: {"told": text})
    for slug, title in (("throttle", "Protect the Mac"), ("idea", "A new idea")):
        plans.create(slug, title)
    plan = plans.read("throttle")
    plan.update(problem="p", behavior="b", pieces=[
        {"id": "p1", "title": "History", "kind": "system", "delivers": "x"},
        {"id": "p2", "title": "Agent", "kind": "repo", "repo": "dotfiles", "delivers": "y"}])
    plans.write("throttle", plan)
    plans.review("throttle", "accepted", "fits the design")
    plans.handoff("throttle")
    Effort.create("ops", "default")
    for piece, to in (("p1", "maintainer"), ("p2", "ops")):
        cli.cmd_plan(argparse.Namespace(action="route", slug="throttle", piece=piece, to=to))
    assert Effort("ops").settings["plans"] == ["throttle"] and Effort.open_maintenance("throttle").settings["plans"] == ["throttle"]
    page = web.render(web.overview(), "csrf")
    side = page[page.index("<aside"):page.index("</aside>")]
    assert "In design" in side and 'href="#b-p-idea"' in side and 'href="#b-p-throttle"' not in side
    ops = page[page.index('id="b-e-ops"'):]
    assert ops.index("From Plan") < ops.index('<a href="#b-p-throttle">Protect the Mac</a>')
    built = page[page.index('id="b-p-throttle"'):]
    assert built.index("Being built in") < built.index('href="#b-m-throttle"') < built.index('href="#b-e-ops"')
    assert "In design: not routed" in page[page.index('id="b-p-idea"'):]


def test_same_second_events_keep_their_order():
    journal = [
        {"at": "2026-10-31T17:18:47+00:00", "event": "hold", "reason": "Paused for the Web Page"},
        {"at": "2026-10-31T17:22:28+00:00", "event": "hold-cleared"},
        {"at": "2026-10-31T17:22:28+00:00", "event": "report", "state": "working"},
    ]
    assert [t for _, t in activity.lines(journal)] == ["Status Report: working", "Hold cleared", "Hold: Paused for the Web Page"]


def test_the_shared_maintainers_live_state_shows_only_on_the_maintenance_effort_its_label_names(dirs, monkeypatch):  # noqa: F811
    own = Effort.overwatch()
    own.enlist("maintainer", pane_id="w0:p9", cwd="/m", role="maintainer", session="s-m", focus="self-contained p2 tool contract")
    monkeypatch.setattr(herdr, "snapshot", lambda: snap(live("w0:p9", "working", "s-m", "/m")))
    monkeypatch.setattr(herdr, "space_names", lambda s: {})
    for slug, state in (("throttle", "done"), ("self-contained", "working")):
        Effort.open_maintenance(slug).report(state, "s", [], [], short="Building p2" if state == "working" else None)
    found = {e["slug"]: e for e in web.overview()}
    assert found["self-contained"]["coordinator"] == "working" and found["throttle"]["coordinator"] is None
    assert web.chip_text(found["throttle"]["coordinator"], web.reported(found["throttle"])) == "Complete"
    assert web.chip_text(found["self-contained"]["coordinator"], web.reported(found["self-contained"])) == "working: Building p2"
    assert '<span class="pill s-none">Complete</span>' in web._effort_view(found["throttle"], "csrf")
    own.update_member("maintainer", focus="")
    assert all(e["coordinator"] is None for e in web.overview() if e["kind"] == "maintenance")
    assert web.chip_text(None, None) == "No report"


def test_every_page_time_is_seans_local_time_in_one_format():
    # Naive local times, given their own offset, so a day that changes DST still lands on 09:05.
    local = lambda **ago: (datetime.now() - timedelta(**ago)).replace(hour=9, minute=5).astimezone()
    today, week, old = local(), local(days=3), local(days=40)
    assert activity.stamp(today.astimezone(timezone.utc).isoformat()) == "09:05"
    assert activity.stamp(week.isoformat()) == week.strftime("%a 09:05")
    assert activity.stamp(old.isoformat()) == f"{old:%b} {old.day} 09:05"
    assert activity.stamp("not a time") == ""


def test_the_report_card_shows_when_it_was_updated_in_local_time():
    at = datetime.now().replace(hour=9, minute=5).astimezone()
    card = web._report({"state": "working", "summary": "s", "results": [], "at": at.astimezone(timezone.utc).isoformat()})
    assert "updated 09:05" in card and "UTC" not in card


def test_each_limited_resource_is_a_bar_with_its_soft_and_hard_marks():
    rules = {"soft": {"pressure": "warn", "available": {"pct": 25}, "swap": {"pct": 50}}, "hard": {"pressure": "critical", "available": {"pct": 10}}}
    machine = {"free_percent": 20, "memory_mb": 8192, "swap_used_mb": 512, "load": [12.0], "cores": 8, "disk_total_mb": 102400, "disk_free_mb": 51200}
    by = {g["metric"]: g for g in limits.gauges(machine, rules)}
    assert by["available"] == {"metric": "available", "label": "available memory", "unit": "gb", "floor": True, "past": "soft",
                               "now": 1.6, "max": 8.0, "soft": 2.0, "hard": 0.8}
    assert (by["swap"]["past"], by["swap"]["soft"], by["swap"]["hard"]) == ("ok", 4.0, None)
    assert (by["load"]["max"], by["load"]["soft"]) == (12.0, None)
    html = web._health({"overwatcher": "idle", "watchers": (1, 1), "memory_used": 80, "pressure": "normal", "level": "soft",
                        "limits": {"soft": {"pressure": "warn"}, "hard": {"pressure": "critical"}}, "gauges": list(by.values())})
    assert "Soft Limit reached" in html and "1.6 GB · past Soft" in html
    assert 'class="mk mk-soft" style="left:25.0%"' in html and 'class="mk mk-hard" style="left:10.0%"' in html
    assert 'aria-label="Available memory 1.6 GB of 8.0 GB; Soft at or below 2.0 GB; Hard at or below 0.8 GB; past Soft"' in html
    assert "No limit set" in html
    assert "no fresh sample" in web._health({"overwatcher": "idle", "watchers": (0, 0), "level": "stale"})
