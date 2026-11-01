import argparse
import io
import json
import subprocess
from datetime import datetime, timedelta, timezone

import pytest

from coordinator import cli, herdr, hook, plans, reporting, system, watch, web
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401


@pytest.fixture
def world(dirs, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(plans, "PLANS", tmp_path / "plans")
    monkeypatch.setattr(hook, "HOOKS", tmp_path / "hooks")
    (tmp_path / "hooks").mkdir()
    working = set()
    monkeypatch.setattr(herdr, "agents", lambda: [{"pane_id": p, "agent_status": "working"} for p in working])
    return working


def report(effort, state):
    effort.report(state, "s", [], [])


def stop_reason(role, slug=None, monkeypatch=None, capsys=None):
    return reporting.stale(Effort(slug)) if role == "coordinator" else reporting.maintainer_reasons()


def test_a_coordinator_cannot_stop_with_a_working_report_once_its_agents_are_done(world):
    effort = Effort.create("conv", "default")
    effort.enlist("conv-pages", pane_id="w2:p3")
    assert reporting.stale(effort) is None
    effort.log("told", agent="conv-pages", told="go")
    assert "no Status Report" in reporting.stale(effort)
    report(effort, "working")
    assert reporting.stale(effort) is None
    effort.log("told", agent="conv-pages", told="next")
    world.add("w2:p3")
    assert reporting.stale(effort) is None
    world.clear()
    why = reporting.stale(effort)
    assert "says working, but no agent is working" in why and "mcp__bus__report_set with state done" in why
    effort.add_pending(agent="conv-pages", context="Push?", choices=["Yes"], thread=[])
    assert reporting.stale(effort) is None
    report(effort, "blocked")
    effort.pop_pending("q1", "yes")
    effort.log("told", agent="conv-pages", told="pushed")
    assert "says blocked, but no Decision is open" in reporting.stale(effort)
    report(effort, "done")
    effort.log("told", agent="conv-pages", told="thanks")
    assert reporting.stale(effort) is None


def test_the_stop_hook_blocks_once_with_the_command(world, monkeypatch, capsys):
    effort = Effort.create("conv", "default")
    report(effort, "working")
    effort.log("told", agent="x", told="y")
    monkeypatch.setattr(hook, "stopped_watchers", lambda role, slug: None)
    monkeypatch.setenv("COORD_EFFORT", "conv")
    (hook.HOOKS / "s1.role").write_text("coordinator\n")
    for active, blocked in ((False, True), (True, False)):
        monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"hook_event_name": "Stop", "stop_hook_active": active, "session_id": "s1"})))
        hook.main()
        out = capsys.readouterr().out
        assert bool(out) == blocked
        if blocked:
            assert "mcp__bus__report_set with state done" in json.loads(out)["reason"]


def test_the_maintainer_owes_a_done_report_when_its_plan_lands_or_is_marked_done(world, monkeypatch, capsys):
    plans.create("throttle", "t")
    plan = plans.read("throttle")
    plan.update(problem="p", behavior="b", approach="a", pieces=[{"id": "p1", "title": "x", "kind": "system", "delivers": "y"}])
    plans.write("throttle", plan)
    work = Effort.maintenance("throttle")
    report(work, "working")
    work.log("routed", piece="p1")
    assert reporting.maintainer_reasons() == []
    work.log("landed", piece="p1", commit="abc")
    (why,) = reporting.maintainer_reasons()
    assert "has landed" in why and "mcp__bus__report_set with state done, effort throttle" in why
    report(work, "done")
    assert reporting.maintainer_reasons() == []
    plans.create("idea", "t")
    idea = Effort.maintenance("idea")
    report(idea, "working")
    idea.update_settings(hold={"reason": "waiting", "at": "2026-10-31T00:00:00+00:00"})
    monkeypatch.setattr(web, "tailscale_name", lambda: None)
    cli.cmd_plan(argparse.Namespace(action="done", slug="idea"))
    capsys.readouterr()
    assert any("idea" in r and "state done" in r for r in reporting.maintainer_reasons())
    monkeypatch.setattr("sys.argv", ["hook", "--role", "maintainer"])
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({"hook_event_name": "Stop", "stop_hook_active": False, "session_id": "s-m"})))
    hook.main()
    assert "mcp__bus__report_set with state done, effort idea" in json.loads(capsys.readouterr().out)["reason"]


def test_landing_a_piece_logs_it_and_clears_its_maintenance_hold(world, tmp_path, monkeypatch, capsys):
    repo = tmp_path / "repo"
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    subprocess.run(["git", "-C", str(repo), "-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "base"], check=True)
    base = subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    subprocess.run(["git", "-C", str(repo), "-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "feat: x\n\n- Plan throttle, piece p3"], check=True)
    assert [(s, p) for s, p, _ in system.landed_pieces(repo, base)] == [("throttle", "p3")]
    plans.create("throttle", "t")
    work = Effort.maintenance("throttle")
    work.update_settings(hold={"reason": "paused for the Web Page", "at": "2026-10-31T00:00:00+00:00"})
    own = Effort.overwatch()
    own.enlist("maintainer", pane_id="w0:p9", cwd=str(repo))
    monkeypatch.setattr(cli, "ROOT", repo)
    monkeypatch.setattr(system, "land", lambda cwd, since=None: {"from": base, "commits": [], "changed": []})
    cli.cmd_land(argparse.Namespace(effort=None, agent="maintainer"))
    capsys.readouterr()
    assert work.settings.get("hold") is None
    assert [e["event"] for e in work.journal(2)] == ["landed", "hold-cleared"]


def test_a_day_old_hold_with_activity_since_is_stale_on_the_page_and_reported_once(world, tmp_path):
    effort = Effort.create("conv", "default")
    old = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat(timespec="seconds")
    effort.update_settings(hold={"reason": "waiting for the crash protection", "at": old})
    assert reporting.stale_hold(effort) is None
    effort.log("told", agent="conv-pages", told="carry on")
    assert reporting.stale_hold(effort).startswith("Hold set 48h ago with activity since")
    own = Effort("overwatch", tmp_path / "ow")
    own.dir.mkdir()
    lines = watch.stale_hold_lines(own)
    assert lines == [f'effort=conv hold=stale why="{reporting.stale_hold(effort)}"'] and watch.stale_hold_lines(own) == []
    html = web._effort_view({"slug": "conv", "pending": {}, "agents": [], "coordinator": "idle", "hold": "waiting for the crash protection",
                             "hold_stale": reporting.stale_hold(effort), "resolved": [], "activity": []}, "csrf")
    assert "Stale: Hold set 48h ago" in html
