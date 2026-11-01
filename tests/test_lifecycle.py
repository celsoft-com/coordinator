import time

import pytest

from coordinator import bus, herdr, identity, setup
from coordinator.effort import Effort

from test_core import dirs  # noqa: F401


def test_the_lifecycle_moves_only_by_its_table_and_keeps_its_history():
    bus.call("agent.request", id="w1", role="maintenance", effort="maintenance:bus")
    identity.launch("w1", "maintenance", "maintenance:bus", "maintainer")
    identity.claim("w1", "s1")
    with pytest.raises(bus.Refused, match="w1 is running; it cannot go to stopped"):
        bus.call("agent.state", id="w1", to="stopped")
    bus.call("agent.state", id="w1", to="retired", why="landed")
    agent = bus.call("agent.get", id="w1")
    assert [h["state"] for h in agent["history"]] == ["setting-up", "starting", "running", "retired"] and agent["history"][-1]["why"] == "landed"
    with pytest.raises(bus.Refused, match="never changes role or Effort"):
        bus.call("agent.request", id="w1", role="repo", effort="conv")


def test_a_slot_holds_only_its_capacity_and_frees_itself_when_an_agent_ends():
    bus.call("agent.request", id="h1", role="harness", effort="harness:", slot="harness")
    with pytest.raises(bus.Refused, match="the harness slot is full \\(h1\\)"):
        bus.call("agent.request", id="h2", role="harness", effort="harness:", slot="harness")
    with pytest.raises(bus.Refused, match="already setting-up"):
        bus.call("agent.request", id="h1", role="harness", effort="harness:", slot="harness")
    bus.call("agent.state", id="h1", to="failed", why="worktree add failed")
    bus.call("agent.request", id="h2", role="harness", effort="harness:", slot="harness")
    assert setup.holding("harness") == ["h2"]
    bus.call("agent.request", id="m1", role="maintenance", effort="maintenance:a", slot="maintenance")
    bus.call("agent.request", id="m2", role="maintenance", effort="maintenance:a", slot="maintenance")
    assert bus.call("slot.show", slot="maintenance") == {"slot": "maintenance", "holding": ["m1", "m2"], "capacity": 2}


def test_setup_records_the_space_and_a_failed_setup_says_why(dirs, monkeypatch):  # noqa: F811
    effort = Effort.maintenance("bus")
    monkeypatch.setattr(setup, "git_root", lambda path: "/r/coordinator")
    monkeypatch.setattr(herdr, "open_worktree", lambda repo, cwd, label: ("w9", "w9:p1"))
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: None)

    class Done:
        stdout = "/w/maint/bus-p3\n"

    monkeypatch.setattr(setup.subprocess, "run", lambda *a, **k: Done())
    placed = setup.space(effort, "bus-p3", "maintenance", "maintainer", ".", "maint/bus-p3")
    agent = bus.call("agent.get", id="bus-p3")
    assert placed["pane_id"] == "w9:p1" and agent["workspace"] == "w9" and agent["branch"] == "maint/bus-p3" and agent["lifecycle"] == "setting-up"
    assert agent["slot"] == "maintenance" and agent["lead"] == "maintainer"

    def broken(*a, **k):
        raise RuntimeError("worktree-add failed")

    monkeypatch.setattr(setup.subprocess, "run", broken)
    with pytest.raises(RuntimeError):
        setup.space(effort, "bus-p4", "maintenance", "maintainer", ".", "maint/bus-p4")
    failed = bus.call("agent.get", id="bus-p4")
    assert failed["lifecycle"] == "failed" and "worktree-add failed" in failed["history"][-1]["why"]


def test_an_agent_whose_pane_lost_its_agent_is_settled_as_exited_before_a_new_start(monkeypatch):
    identity.launch("maintainer", "maintainer", "", "overwatch", pane="w3:p1")
    identity.claim("maintainer", "s1")
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: None)
    setup.settle_gone("maintainer")
    assert bus.call("agent.get", id="maintainer")["lifecycle"] == "exited"


def test_an_agent_still_starting_never_counts_as_exited_and_one_that_never_came_up_fails(monkeypatch):
    identity.launch("planner-x", "planner", "plan:x", "overwatch", pane="w3:p2")
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: None)
    setup.settle_gone("planner-x")
    assert bus.call("agent.get", id="planner-x")["lifecycle"] == "starting" and bus.call("failures") == []
    later = time.time() + setup.START_SECONDS + 1
    monkeypatch.setattr(setup.time, "time", lambda: later)
    setup.settle_gone("planner-x")
    assert bus.call("agent.get", id="planner-x")["lifecycle"] == "failed"
    assert [f["kind"] for f in bus.call("failures")] == ["start"]


def test_an_asked_for_exit_settles_as_stopped_but_an_unasked_one_never_does(monkeypatch):
    from conftest import register
    from coordinator import lifecycle
    register(("planner-old", "planner", "plan:old", "overwatch", "w2:pS"), ("coord-a", "coordinator", "a", "overwatch", "w1:p2"),
             ("w1", "maintenance", "maintenance:x", "maintainer", "w3:p1"), ("planner-new", "planner", "plan:new", "overwatch", "w2:p9"))
    bus.call("agent.state", id="coord-a", to="stopping", why="Sean stopped it")
    bus.call("agent.launch", id="planner-new", role="planner", effort="plan:new")
    now = time.time()
    # The mirror of Herdr shows every pane empty, as after each exit.
    bus.write(["herdr"], {"at": now, "ok": True, "agents": []})
    # A handed-off Planner that is running is settled; one still starting never is, and an unasked worker exit is left alone.
    assert sorted(bus.call("agent.settle", now=now, handed_off=["planner-old", "planner-new"])) == ["coord-a", "planner-old"]
    assert [bus.call("agent.get", id=i)["lifecycle"] for i in ("planner-old", "coord-a", "w1", "planner-new")] == ["stopped", "stopped", "running", "starting"]
    # A stale or failed mirror proves nothing.
    bus.call("agent.state", id="w1", to="stopping")
    assert bus.call("agent.settle", now=now + lifecycle.MIRROR_SECONDS + 1) == []
    bus.write(["herdr"], {"at": now, "ok": False, "agents": []})
    assert bus.call("agent.settle", now=now) == []
