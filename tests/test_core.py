import json

import pytest

from coordinator import bus, effort as effort_mod
from coordinator.effort import Effort, agent_name, check_name, fitted_name
from coordinator.watch import fmt, transitions


@pytest.fixture
def dirs(tmp_path, monkeypatch):
    archetypes = tmp_path / "archetypes"
    (archetypes / "default").mkdir(parents=True)
    (archetypes / "default" / "orders.md").write_text("orders")
    (archetypes / "default" / "policy.md").write_text("policy")
    monkeypatch.setattr(effort_mod, "EFFORTS", tmp_path / "efforts")
    monkeypatch.setattr(effort_mod, "ARCHETYPES", archetypes)
    return tmp_path


def test_agent_name_is_herdr_safe():
    assert agent_name("Big Effort", "My.Repo", "security") == "big-effort-my-repo-security"
    assert agent_name("9lives") == "a9lives"
    assert len(agent_name("x" * 50)) == 32


def test_fitted_name_shortens_deterministically_and_keeps_long_names_apart():
    assert fitted_name("bus-repair", "queue") == "bus-repair-queue"
    one, other = fitted_name("bus-repair", "restart-waits-for-land"), fitted_name("bus-repair", "restart-waits-for-lane")
    assert len(one) == 32 and one == fitted_name("bus-repair", "restart-waits-for-land") and one != other
    assert check_name(one) == one


@pytest.mark.parametrize("bad", ["", "x" * 33, "9lives", "Big", "a b", "-a"])
def test_check_name_refuses_what_herdr_refuses(bad):
    with pytest.raises(SystemExit, match="Herdr's rule"):
        check_name(bad)


def test_transitions_report_attention_only():
    assert transitions({}, {"a": "working"}) == []
    assert transitions({"a": "working"}, {"a": "blocked"}) == [("a", "blocked", "working")]
    assert transitions({"a": "idle"}, {"a": "done"}) == []
    assert transitions({"a": "idle"}, {"a": "blocked"}) == [("a", "blocked", "idle")]
    assert transitions({"a": "idle"}, {}) == [("a", "gone", "idle")]


def test_fmt_quotes_only_when_needed():
    assert fmt(agent="a", said="two words", status="done") == 'agent=a said="two words" status=done'


def test_create_copies_archetype(dirs):
    e = Effort.create("demo", "default")
    assert (e.dir / "orders.md").read_text() == "orders"
    assert "only to this Effort" in (e.dir / "CLAUDE.md").read_text()
    assert e.roster == {}
    assert e.settings["threshold"] == 0.85
    with pytest.raises(SystemExit):
        Effort.create("demo", "default")


def test_confidence_and_archetype_round_trip(dirs):
    e = Effort.create("demo", "default")
    e.enlist("demo-api", pane_id="w1:p1", repo="/r/api", mode="main", role="dev", kind="claude")
    e.add_precedent("naming", "q", "d", "d", True)
    e.add_precedent("naming", "q", "d", "other", False)
    assert e.confidence() == {"naming": {"seen": 2, "agreed": 1, "rate": 0.5}}

    e.save_archetype("api-team")
    lineup = json.loads((dirs / "archetypes" / "api-team" / "lineup.json").read_text())
    assert lineup == [{"name": "demo-api", "repo": "/r/api", "mode": "main", "role": "dev", "kind": "claude"}]

    fresh = Effort.create("next", "api-team")
    assert fresh.confidence()["naming"]["seen"] == 2
    assert fresh.get("lineup") == lineup


def test_discharge_ignores_unknown_agent(dirs):
    e = Effort.create("demo", "default")
    e.enlist("demo-api", pane_id="w1:p1")
    before = e.journal(100)
    roster = e.roster
    e.discharge("nobody")
    assert e.journal(100) == before
    assert e.roster == roster
    e.discharge("demo-api")
    assert e.roster == {}
    assert e.journal(1)[0]["event"] == "discharged"


def test_release_puts_attached_tab_back(dirs, monkeypatch):
    import argparse
    from coordinator import cli, herdr
    e = Effort.create("demo", "default")
    origin = {"tab_id": "w2B:t2", "label": "cc/pages", "moved": False, "name": None}
    e.enlist("demo-pages", pane_id="w2B:p3", mode="attached", origin=origin)
    calls = []
    monkeypatch.setattr(herdr, "agent_by_pane", lambda p: {"pane_id": p})
    monkeypatch.setattr(herdr, "restore", lambda p, o: calls.append(("restore", p, o)) or p)
    monkeypatch.setattr(herdr, "call", lambda *a: calls.append(a) or {})
    cli.cmd_release(argparse.Namespace(effort="demo", agent="demo-pages"))
    assert calls == [("restore", "w2B:p3", origin), ("agent", "rename", "w2B:p3", "--clear")]
    assert e.roster == {}


def test_land_tells_exactly_the_agents_each_change_concerns(dirs, monkeypatch):
    import argparse
    from coordinator import bus, cli, identity, system

    landed = {"landed": "overwatch-maint", "commits": ["abc feat: x"], "changed": ["src/coordinator/cli.py"]}
    from conftest import approved_as
    approved_as(monkeypatch)
    monkeypatch.setattr(system, "land", lambda cwd, since=None, head=None, role=None, commits=None: dict(landed))
    e = Effort.create("demo", "default")
    e.enlist("maintainer", pane_id="w1:p1", cwd="/wt")
    for agent_id, role, effort, lead in (("coord-demo", "coordinator", "demo", "overwatch"), ("demo-api", "repo", "demo", "coord-demo")):
        identity.launch(agent_id, role, effort, lead)
    cli.cmd_land(argparse.Namespace(effort="demo", agent="maintainer", head="abc"))
    assert e.journal(1)[0]["told"] == ["coord-demo"]
    assert "Restart your Watcher now" in bus.call("inbox", id="coord-demo")[0]["text"] and bus.call("inbox", id="demo-api") == []

    landed["changed"] = ["tests/test_core.py"]
    cli.cmd_land(argparse.Namespace(effort="demo", agent="maintainer", head="abc"))
    assert e.journal(1)[0]["told"] == []


def test_tell_coordinator_prefixes_and_targets_one(dirs, monkeypatch):
    from coordinator import agents, system

    from conftest import inbox, register

    Effort.create("demo", "default").update_settings(coordinator_pane="w2:p1")
    Effort.create("idle", "default")
    register(("overwatch", "overwatch", "", None), ("coord-demo", "coordinator", "demo", "overwatch"))
    assert system.tell_coordinator("demo", "landed")["to"] == "coord-demo"
    assert system.tell_coordinator("idle", "landed") == "never launched"
    assert system.broadcast("System update landed: x.")["demo"]["to"] == "coord-demo"
    assert inbox("coord-demo") == ["OW>COORD: landed", "OW>COORD: System update landed: x."]


def test_watch_surfaces_agent_question_as_decision(monkeypatch):
    from coordinator import agents, watch

    brief = {"agent": "w2B:p3", "need": "question", "question": "Is page_files created or renamed?", "options": ["1. create table", "2. rename from files"]}
    monkeypatch.setattr(agents, "brief", lambda pane, limit, context: brief)
    line = watch.describe(None, "conv-pages", "w2B:p3", "blocked", "cc/pages · platform-conversion")
    assert line == (
        'agent=conv-pages space="cc/pages · platform-conversion" status=blocked need=question '
        'q="Is page_files created or renamed?" options="1. create table | 2. rename from files"'
    )


def test_gate_needs_auto_and_threshold(dirs, monkeypatch):
    from coordinator import gate, llm

    e = Effort.create("demo", "default")
    seen = {}

    def complete(model, system, user, schema):
        seen["system"] = system
        return {"model": model, "content": json.dumps({"decision": "auto", "confidence": seen["confidence"], "category": "db-migration", "reason": "r"})}

    monkeypatch.setattr(llm, "available", lambda: True)
    monkeypatch.setattr(llm, "complete", complete)
    seen["confidence"] = 0.95
    assert gate.decide(e, "a", "q", "d", None)["auto"]
    assert "scope, product direction, architecture" in seen["system"]
    seen["confidence"] = 0.6
    assert not gate.decide(e, "a", "q", "d", None)["auto"]


def test_watch_restart_emits_only_changes_and_carries_blocked(dirs, monkeypatch, capsys):
    from coordinator import agents, watch

    e = Effort.create("demo", "default")
    for name in ("a", "b", "c"):
        e.enlist(name, pane_id=f"p-{name}")
    live = {"a": "blocked", "b": "done", "c": "working"}
    monkeypatch.setattr(watch, "roster_snapshot", lambda effort: (dict(live), {n: f"p-{n}" for n in live}, {}))
    monkeypatch.setattr(watch, "describe", lambda effort, name, pane, status, space=None: f"agent={name} status={status}")

    watch.roster_step(e, *watch.resume(e))
    assert capsys.readouterr().out.splitlines() == ["agent=a status=blocked", "agent=b status=done"]

    before, carried = watch.resume(e)
    assert carried == {"a"}
    before = watch.roster_step(e, before, carried)
    assert capsys.readouterr().out.splitlines() == ["agent=a status=blocked carried=yes"]
    before = watch.roster_step(e, before)
    assert capsys.readouterr().out == ""

    live["c"] = "done"
    e.discharge("b")
    del live["b"]
    watch.roster_step(e, *watch.resume(e))
    assert capsys.readouterr().out.splitlines() == ["agent=c status=done", "agent=a status=blocked carried=yes"]


def test_overwatch_restart_skips_seen_coordinator_states(dirs, monkeypatch, capsys):
    from coordinator import watch

    own = Effort.overwatch()
    states = {"conv": "running", "ops": "blocked"}
    monkeypatch.setattr(watch, "coordinator_snapshot", lambda: (dict(states), {"conv": "s/coordinator"}))
    monkeypatch.setattr(watch, "roster_step", lambda effort, before, carried=frozenset(): {})

    watch.overwatch_step(own, watch.seen(own, "coordinators"), {}, set())
    assert capsys.readouterr().out.splitlines() == [
        'effort=conv space=s/coordinator coordinator=running was=new',
        "effort=ops coordinator=blocked was=new",
    ]
    watch.overwatch_step(own, watch.seen(own, "coordinators"), {}, set())
    assert capsys.readouterr().out == ""
    states.update(conv="blocked", ops="running")
    watch.overwatch_step(own, watch.seen(own, "coordinators"), {}, set())
    assert capsys.readouterr().out == ""
    states["conv"] = "stopped"
    watch.overwatch_step(own, watch.seen(own, "coordinators"), {}, set())
    assert capsys.readouterr().out.splitlines() == ['effort=conv space=s/coordinator coordinator=stopped was=blocked']
    states["conv"] = "running"
    watch.overwatch_step(own, watch.seen(own, "coordinators"), {}, set())
    assert capsys.readouterr().out.splitlines() == ['effort=conv space=s/coordinator coordinator=running was=stopped']


def test_overwatch_prints_server_down_once_per_outage(dirs, monkeypatch, capsys):
    from coordinator import server, watch

    own = Effort.overwatch()
    monkeypatch.setattr(watch, "coordinator_snapshot", lambda: ({}, {}))
    monkeypatch.setattr(watch, "roster_step", lambda effort, before, carried=frozenset(): {})
    up = {"now": server.UP}
    monkeypatch.setattr(server, "status", lambda: server.Status(up["now"], "test", pane="w1:p4"))
    watch.overwatch_step(own, {}, {}, set())
    assert capsys.readouterr().out == ""
    for outage in range(2):
        up["now"] = server.DOWN
        for _ in range(3):
            watch.overwatch_step(own, {}, {}, set())
        assert capsys.readouterr().out.splitlines() == ['server=down pane=w1:p4 run="mise run coord -- web start"']
        up["now"] = server.UP
        watch.overwatch_step(own, {}, {}, set())
        assert capsys.readouterr().out == ""
    # A planned restart is no outage: nothing is printed while the restart holds the start lock.
    up["now"] = server.RESTARTING
    watch.overwatch_step(own, {}, {}, set())
    assert capsys.readouterr().out == ""


def test_stuck_due_reemits_at_growing_intervals():
    from coordinator import watch

    track, due = watch.stuck_due({}, {"a": "blocked", "b": "working"}, 0)
    assert due == [] and list(track) == ["a"]
    emitted = []
    for minute in range(1, 40):
        track, due = watch.stuck_due(track, {"a": "blocked"}, minute * 60)
        emitted += [m for _, m in due]
    assert emitted == [3, 6, 12, 24]
    track, due = watch.stuck_due(track, {"a": "working"}, 2400)
    assert track == {} and due == []
    track, due = watch.stuck_due({"a": {"since": 0, "sent": 0}}, {"a": "blocked"}, 3600)
    assert due == [("a", 60)] and watch.stuck_due(track, {"a": "blocked"}, 3660)[1] == []


def test_watch_reemits_stuck_agent_with_its_screen(dirs, monkeypatch, capsys):
    from coordinator import agents, watch

    e = Effort.create("demo", "default")
    e.enlist("conv-platform", pane_id="p1")
    clock = {"now": 1000.0}
    review = {"agent": "p1", "need": "review", "part": "all 2 answered", "questions": ["Push", "Servers"], "answers": ["Push it? → Yes"], "options": ["1. Submit answers", "2. Cancel"]}
    monkeypatch.setattr(watch.time, "time", lambda: clock["now"])
    monkeypatch.setattr(agents, "brief", lambda pane, limit, context: review)
    monkeypatch.setattr(watch, "roster_snapshot", lambda effort: ({"conv-platform": "blocked"}, {"conv-platform": "p1"}, {"p1": "cc/platform"}))

    before = watch.roster_step(e, {"conv-platform": "blocked"})
    assert capsys.readouterr().out == ""
    clock["now"] += 200
    before = watch.roster_step(e, before)
    assert capsys.readouterr().out.strip() == (
        'agent=conv-platform space=cc/platform status=blocked need=review part="all 2 answered" questions="Push | Servers" '
        'answers="Push it? → Yes" options="1. Submit answers | 2. Cancel" stuck=3'
    )
    clock["now"] += 60
    watch.roster_step(e, before)
    assert capsys.readouterr().out == ""


def test_overwatch_reemits_stuck_coordinator(dirs, monkeypatch, capsys):
    from coordinator import agents, watch

    own = Effort.overwatch()
    Effort.create("conv", "default").update_settings(coordinator_pane="w2:p1")
    clock = {"now": 0.0}
    monkeypatch.setattr(watch.time, "time", lambda: clock["now"])
    monkeypatch.setattr(watch, "coordinator_snapshot", lambda: ({"conv": "blocked"}, {}))
    monkeypatch.setattr(watch, "roster_step", lambda effort, before, carried=frozenset(): {})
    monkeypatch.setattr(agents, "brief", lambda pane, limit, context: {"agent": pane, "status": "blocked", "said": "Waiting on   you"})

    before = watch.overwatch_step(own, {}, {}, set())[0]
    capsys.readouterr()
    clock["now"] = 400
    watch.overwatch_step(own, before, {}, set())
    assert capsys.readouterr().out.strip() == 'effort=conv coordinator=blocked need=unknown said="Waiting on you" stuck=6'


def test_overwatch_leaves_a_coordinator_asking_sean_alone(dirs, monkeypatch, capsys):
    from coordinator import agents, watch

    own = Effort.overwatch()
    Effort.create("conv", "default").update_settings(coordinator_pane="w2:p1")
    Effort.create("ops", "default").update_settings(coordinator_pane="w2:p2")
    clock = {"now": 0.0}
    screens = {
        "w2:p1": {"agent": "w2:p1", "need": "question", "question": "Open the PR?", "options": ["1. Yes", "2. No"]},
        "w2:p2": {"agent": "w2:p2", "need": "permission", "title": "Bash command"},
    }
    monkeypatch.setattr(watch.time, "time", lambda: clock["now"])
    monkeypatch.setattr(watch, "coordinator_snapshot", lambda: ({"conv": "blocked", "ops": "blocked"}, {}))
    monkeypatch.setattr(watch, "roster_step", lambda effort, before, carried=frozenset(): {})
    monkeypatch.setattr(agents, "brief", lambda pane, limit, context: screens[pane])

    before = watch.overwatch_step(own, {}, {}, set())[0]
    capsys.readouterr()
    printed = []
    for minute in range(1, 70):
        clock["now"] = minute * 60
        watch.overwatch_step(own, before, {}, set())
        printed += capsys.readouterr().out.splitlines()
    assert [line for line in printed if "effort=conv" in line] == []
    assert [line.rsplit("stuck=", 1)[1] for line in printed if "effort=ops" in line] == ["3", "6", "12", "24", "48"]
    assert all("need=permission" in line for line in printed if "effort=ops" in line)


def test_tell_overwatch_opens_with_coord_to_ow(dirs, monkeypatch, capsys):
    import argparse

    from coordinator import agents, cli, herdr, system

    from conftest import inbox, register

    Effort.create("demo", "default")
    tokens = register(("overwatch", "overwatch", "", None), ("coord-demo", "coordinator", "demo", "overwatch"))
    monkeypatch.setenv("COORD_AGENT_TOKEN", tokens["coord-demo"])
    cli.cmd_tell_overwatch(argparse.Namespace(effort="demo", text=["choose", "lost", "a", "free-text", "answer"]))
    assert inbox("overwatch") == ["COORD>OW: coord-demo: choose lost a free-text answer"]
    assert bus.get().call("inbox", auth=(None, None), id="overwatch", all=True)[0]["from"] == "coord-demo"


def test_push_sends_main_to_github_and_reports_the_head_or_the_failure(tmp_path):
    import subprocess
    from coordinator import system

    def run(*args, cwd=tmp_path):
        subprocess.run(args, cwd=cwd, check=True, capture_output=True)

    run("git", "init", "-q", "--bare", "remote.git")
    run("git", "init", "-q", "-b", "main", "live")
    live = tmp_path / "live"
    run("git", "-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "one", cwd=live)
    assert "push_failed" in system.push(live, "main")
    run("git", "remote", "add", "origin", str(tmp_path / "remote.git"), cwd=live)
    head = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=live, capture_output=True, text=True).stdout.strip()
    assert system.push(live, "main") == {"pushed": head}
