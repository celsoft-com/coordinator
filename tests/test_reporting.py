import argparse
import io
import json
import subprocess
from datetime import datetime, timedelta, timezone

import pytest

from coordinator import cli, herdr, hook, plans, reporting, system, watch, web
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401

REAL_COMMITTED = reporting.committed


@pytest.fixture
def world(dirs, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(plans, "PLANS", tmp_path / "plans")
    monkeypatch.setattr(hook, "HOOKS", tmp_path / "hooks")
    (tmp_path / "hooks").mkdir()
    monkeypatch.setattr(reporting, "committed", lambda slug: ())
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
    effort.add_pending(agent="conv-pages", context="Push?", choices=["Yes"], thread=[], background="b")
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
    plan.update(problem="p", behavior="b", pieces=[{"id": "p1", "title": "x", "kind": "system", "delivers": "y"}])
    plans.write("throttle", plan)
    work = Effort.open_maintenance("throttle")
    report(work, "working")
    work.log("routed", piece="p1")
    assert reporting.maintainer_reasons() == []
    work.log("landed", piece="p1", commit="abc")
    (why,) = reporting.maintainer_reasons()
    assert "has landed" in why and "mcp__bus__report_set with state done, effort throttle" in why
    report(work, "done")
    assert reporting.maintainer_reasons() == []
    plans.create("idea", "t")
    idea = Effort.open_maintenance("idea")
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
    work = Effort.open_maintenance("throttle")
    work.update_settings(hold={"reason": "paused for the Web Page", "at": "2026-10-31T00:00:00+00:00"})
    own = Effort.overwatch()
    own.enlist("maintainer", pane_id="w0:p9", cwd=str(repo))
    monkeypatch.setattr(cli, "ROOT", repo)
    from conftest import approved_as
    approved_as(monkeypatch)
    monkeypatch.setattr(system, "land", lambda cwd, since=None, head=None, role=None, commits=None: {"from": base, "commits": [], "changed": []})
    cli.cmd_land(argparse.Namespace(effort=None, agent="maintainer", head="abc"))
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


def test_a_page_never_reports_done_while_a_decision_is_open(world):
    for effort in (Effort.create("conv", "default"), Effort.open_maintenance("throttle"), Effort.harness(), Effort.architect()):
        pid = effort.add_pending(about="Ship it?", context="c", choices=["Yes"], thread=[], background="b")
        effort.add_to_thread(pid, "sean", "Yes")
        with pytest.raises(SystemExit) as refused:
            report(effort, "done")
        assert f"{pid}: Ship it?" in str(refused.value) and "resolve" in str(refused.value) and "force-close" in str(refused.value)
        assert effort.reports(1) == []
        report(effort, "working")
        effort.pop_pending(pid, "yes")
        report(effort, "done")
        assert effort.reports(1)[0]["state"] == "done"


def test_abandoning_closes_every_open_decision_with_the_reason(world):
    effort = Effort.open_maintenance("throttle")
    effort.add_pending(about="Ship it?", context="c", choices=["Yes"], thread=[], background="b")
    effort.add_pending(about="Which way?", context="c", choices=["A"], thread=[], background="b")
    effort.report("abandoned", "Sean dropped the Plan", [], [])
    assert effort.pending == {}
    assert effort.reports(1)[0]["closed"] == ["q1", "q2"]
    assert [(r["id"], r["outcome"]) for r in effort.resolved(5)] == [(p, "Closed by the abandoned report: Sean dropped the Plan") for p in ("q1", "q2")]
    assert [e["id"] for e in effort.journal(10) if e["event"] == "abandon-closed"] == ["q1", "q2"]


def test_a_new_decision_is_refused_on_a_done_or_abandoned_page_until_a_working_report(world):
    effort = Effort.create("conv", "default")
    for state in ("done", "abandoned"):
        report(effort, state)
        with pytest.raises(SystemExit, match=f"latest report is {state}: record a working report first"):
            effort.add_pending(about="Late", context="c", choices=[], thread=[], background="b")
        assert effort.pending == {}
    report(effort, "working")
    assert effort.add_pending(about="Now", context="c", choices=[], thread=[], background="b") == "q1"


def test_a_chat_question_on_a_done_page_is_denied_with_why(world):
    from coordinator import decisions
    effort = Effort.create("conv", "default")
    report(effort, "done")
    out = decisions.pre_tool(effort, {"tool_input": {"questions": [{"question": "Ship?", "options": [{"label": "Yes"}]}]}})
    assert out["hookSpecificOutput"]["permissionDecision"] == "deny" and "record a working report" in out["hookSpecificOutput"]["permissionDecisionReason"]


def test_effort_check_finds_a_page_done_over_an_open_decision_from_before_the_rule(world):
    from coordinator import bus, repair
    effort = Effort.create("conv", "default")
    bus.write([*effort.key, "pending", "q7"], {"about": "Old question", "thread": []})
    bus.append([*effort.key, "reports"], {"at": "2026-10-31T00:00:00+00:00", "state": "done", "summary": "s", "results": []})
    problems = repair.effort_check(None, "conv")["problems"]
    assert any("latest report is done while Decisions are open (q7: Old question)" in p and "resolve or force-close" in p for p in problems)


def test_the_cli_and_its_tool_get_the_refusal_from_the_report_op(world, capsys):
    effort = Effort.create("conv", "default")
    effort.add_pending(about="Push?", context="c", choices=["Yes"], thread=[], background="b")
    args = cli.parser().parse_args(["--effort", "conv", "report", "set", "--state", "done", "--summary", "s"])
    with pytest.raises(SystemExit, match="q1: Push"):
        args.fn(args)
    from coordinator import actions
    assert actions.ACTIONS["report_set"].command == ("report", "set")


def test_the_maintainer_is_never_told_to_report_done_over_an_open_decision(world):
    plans.create("throttle", "t")
    plan = plans.read("throttle")
    plan.update(problem="p", behavior="b", pieces=[{"id": "p1", "title": "x", "kind": "system", "delivers": "y"}])
    plans.write("throttle", plan)
    work = Effort.open_maintenance("throttle")
    report(work, "working")
    work.add_pending(about="Which way?", context="c", choices=["A"], thread=[], background="b")
    work.log("landed", piece="p1", commit="abc")
    (why,) = reporting.maintainer_reasons()
    assert "q1: Which way?" in why and "state done" not in why
    work.pop_pending("q1", "A")
    (why,) = reporting.maintainer_reasons()
    assert "mcp__bus__report_set with state done" in why


def test_the_coordinator_is_not_told_to_report_done_over_an_answered_unresolved_decision(world):
    effort = Effort.create("conv", "default")
    report(effort, "working")
    effort.add_pending(about="Push?", context="c", choices=["Yes"], thread=[], background="b")
    effort.add_to_thread("q1", "sean", "Yes")
    effort.log("told", agent="x", told="y")
    assert reporting.stale(effort) is None


def test_a_done_page_shows_what_it_rests_on_and_what_is_still_open(world, monkeypatch):
    from coordinator import bus, mirror
    monkeypatch.setattr(mirror, "view", lambda *a, **k: {"agents": [], "spaces": {}})
    plans.create("throttle", "t")
    plan = plans.read("throttle")
    plan.update(problem="p", behavior="b", status="executing", pieces=[
        {"id": "p1", "title": "x", "kind": "system", "delivers": "y"}, {"id": "p2", "title": "x", "kind": "system", "delivers": "y"}])
    plans.write("throttle", plan)
    work = Effort.open_maintenance("throttle")
    assert reporting.standing(work) is None
    work.log("landed", piece="p1", commit="abc")
    work.report("done", "s", [{"label": "History", "value": "on"}], [])
    bus.write([*work.key, "pending", "q4"], {"about": "Old question", "thread": []})
    work.update_settings(hold={"reason": "waiting on Sean", "at": "2026-10-31T00:00:00+00:00"})
    found = reporting.standing(work)
    assert found["why"] == ["landed p1", "results: History"]
    assert found["open"] == ["Decision q4: Old question", "Hold: waiting on Sean", "Plan throttle: p2 not landed", "Plan throttle is still executing"]
    page = web.render(web.overview(), "c" * 64)
    assert "Done because: landed p1; results: History" in page and "Still open: Decision q4: Old question" in page and "· 4 still open" in page


def test_landed_pieces_include_main_commits_from_before_landing_logged_them(world, monkeypatch, tmp_path):
    repo = tmp_path / "main"
    repo.mkdir()
    for args in (("init", "-q", "-b", "main"), ("commit", "-q", "--allow-empty", "-m", "feat: x\n\nPlan throttle, piece p3"),
                 ("commit", "-q", "--allow-empty", "-m", "feat: y\n\nPlan throttle-two, piece p9")):
        subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", *args], check=True)
    monkeypatch.setattr(reporting.bus, "MAIN", repo)
    monkeypatch.setattr(reporting, "committed", REAL_COMMITTED)
    assert reporting.committed("throttle") == ("p3",)
    work = Effort.open_maintenance("throttle")
    work.log("landed", piece="p1", commit="abc")
    assert reporting.landed(work) == ["p1", "p3"]
