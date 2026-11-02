"""Cleaning up a Session: chosen steps run in order, the preview shows what deleting loses, and forgetting tells the lanes it messaged."""

import subprocess

import pytest

from conftest import add
from coordinator.herdr.pane import Pane
from coordinator.model import SEAN, SessionKind, SessionState
from coordinator.system import Refused

API = "acme/api"


@pytest.fixture
def agent(system, herdr):
    system.launcher.launches = True
    s = system.launcher.start("free", "web/login", "x", parent=SEAN, repo=API)
    return system.bus.session(s.id)


def test_an_agent_can_have_every_step_and_all_but_the_branch_are_ticked(system, agent):
    p = system.cleanup.preview(agent.id)
    assert [(s["step"], s["ticked"]) for s in p.steps] == [("stop", True), ("close", True), ("worktree", True), ("branch", False), ("forget", True)]
    assert p.label == "acme/api@web/login"


def test_one_of_seans_own_sessions_has_no_worktree_or_branch_steps(system):
    add(system, "mine", kind=SessionKind.USER, key="notes")
    assert [s["step"] for s in system.cleanup.preview("mine").steps] == ["stop", "close", "forget"]


def test_the_preview_shows_uncommitted_changes_and_commits_on_no_remote(system, agent, tmp_path):
    checkout = system.launcher.checkout(API)
    worktree = tmp_path / "wt"
    subprocess.run(["git", "-C", str(checkout), "worktree", "add", "-q", "-b", "web/login", str(worktree)], check=True)
    (worktree / "new.txt").write_text("x")
    subprocess.run(["git", "-C", str(worktree), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "local work"], check=True)
    system.bus.update_session(agent.id, cwd=str(worktree))
    p = system.cleanup.preview(agent.id)
    assert p.changes == ["?? new.txt"] and [line.split(" ", 1)[1] for line in p.unpushed] == ["local work", "init"]


def test_chosen_steps_run_in_order_and_a_partial_cleanup_keeps_the_lane(system, herdr, agent):
    herdr.panes_now = [Pane(id=agent.pane, workspace="w1", cwd=agent.cwd, claude_session=agent.id)]
    system.cleanup.run(agent.id, ["worktree", "stop"], wait=True)
    assert herdr.ended == [agent.pane] and herdr.closed == [] and herdr.removed == [(API, "web/login", True)]
    rec = system.bus.session(agent.id)
    assert rec.state is SessionState.STOPPED and not rec.is_live
    assert system.bus.lane(agent.address)


def test_forget_releases_its_issues_tells_the_lanes_it_messaged_then_removes_it_and_its_messages(system, agent):
    add(system, "other", repo=API, key="other")
    system.messaging.send("acme/api@other", "message", {"to": agent.address, "text": "hi"})
    system.messaging.send(agent.address, "message", {"to": SEAN, "text": "for sean"})
    system.issues.open(agent.address, "fix", "Fix it", "", None, holder=agent.address)
    system.cleanup.run(agent.id, ["stop", "forget"], wait=True)
    assert system.bus.lane(agent.address) is None and system.bus.find(id=agent.id) is None
    assert system.bus.issue("acme/api#fix").holder is None
    msgs = system.bus.snapshot().messages
    assert not [m for m in msgs if agent.address in (m.to, m.sender)]
    told = [m for m in msgs if m.to == "acme/api@other"]
    assert told[-1].sender == "bus" and "cleaned up the lane acme/api@web/login" in told[-1].body["text"]
    with pytest.raises(Refused, match="no record of the lane"):
        system.messaging.send(SEAN, "message", {"to": agent.address, "text": "x"})


def test_a_cleanup_with_no_steps_or_an_unknown_step_is_refused(system, agent):
    with pytest.raises(Refused, match="choose at least one"):
        system.cleanup.run(agent.id, [])
    with pytest.raises(Refused, match="unknown cleanup step"):
        system.cleanup.run(agent.id, ["explode"])


def test_deleting_a_branch_that_was_never_made_is_done_and_the_cleanup_goes_on(system, agent):
    system.cleanup.run(agent.id, ["branch", "forget"], wait=True)
    assert system.bus.find(id=agent.id) is None


def test_a_pane_that_now_runs_another_claude_is_never_stopped_or_closed(system, herdr, agent):
    herdr.panes_now = [Pane(id=agent.pane, workspace="w1", cwd=agent.cwd, claude_session="someone-else")]
    system.cleanup.run(agent.id, ["stop", "close", "forget"], wait=True)
    assert herdr.ended == [] and herdr.closed == [] and system.bus.find(id=agent.id) is None


def test_forgetting_an_older_session_of_a_lane_removes_only_its_record(system, agent):
    newer = agent.model_copy(update={"id": "newer", "started": "2099-01-01T00:00:00+00:00"})
    system.bus.add_session(newer)
    system.messaging.send(SEAN, "message", {"to": agent.address, "text": "keep me"})
    system.cleanup.run(agent.id, ["forget"], wait=True)
    assert system.bus.find(id=agent.id) is None and system.bus.lane(agent.address).id == "newer"
    assert [m.body["text"] for m in system.bus.snapshot().messages if m.to == agent.address] == ["keep me"]


def test_forgetting_one_of_seans_own_sessions_leaves_its_pane_and_the_tracker_never_records_it_again(system, herdr):
    from coordinator.herdr.pane import Pane
    pane = Pane(id="w9:p1", workspace="w9", cwd="/x", claude_session="mine")
    herdr.panes_now = [pane]
    system.tracker.sync([pane])
    assert system.bus.find(id="mine")
    system.cleanup.run("mine", ["forget"], wait=True)
    system.tracker.sync([pane])
    assert system.bus.find(id="mine") is None and herdr.ended == [] and herdr.closed == []
