"""Bringing a known lane back up, taking the first step that works: reconnect, resume, then a fresh Claude told it was restarted."""

import shlex
from pathlib import Path

import pytest

from coordinator.herdr import Pane
from coordinator.model import SEAN, SessionState
from coordinator.system import Refused


def typed(command):
    """The claude argv the launch script a pane is told to run execs."""
    return shlex.split(Path(command[1]).read_text())[1:]

API = "acme/api"


@pytest.fixture
def ended(system):
    system.launcher.launches = True
    s = system.launcher.start("free", "web/login", "fix the login", parent=SEAN, repo=API)
    system.bus.update_session(s.id, ended="2026-01-01T00:00:00+00:00", state=SessionState.GONE)
    return s


def test_a_lane_the_bus_never_knew_is_refused(system):
    with pytest.raises(Refused, match="no record of the lane acme/api@nowhere"):
        system.lanes.bring_up("acme/api@nowhere")


def test_a_lane_whose_claude_still_runs_is_reconnected_without_a_launch(system, herdr, ended):
    herdr.panes_now = [Pane("w1:p30", claude_session=ended.id)]
    system.lanes.bring_up(ended.address, wait=True)
    s = system.bus.live_at(ended.address)
    assert s.id == ended.id and s.pane == "w1:p30" and herdr.relaunched == []


def test_a_lane_resumes_its_own_conversation_first(system, herdr, ended):
    system.lanes.bring_up(ended.address, wait=True)
    s = system.bus.live_at(ended.address)
    assert s.id == ended.id
    branch, path, command = herdr.relaunched[0]
    argv = typed(command)
    assert (branch, path) == ("web/login", ended.cwd) and argv[argv.index("--resume") + 1] == ended.id and "--session-id" not in argv


def test_when_resume_fails_a_fresh_claude_is_told_it_was_restarted(system, herdr, ended):
    herdr.fails = {ended.id}
    system.lanes.bring_up(ended.address, wait=True)
    s = system.bus.live_at(ended.address)
    assert s.id != ended.id and s.key == "web/login" and s.parent == SEAN and s.task == "fix the login"
    argv = typed(herdr.relaunched[1][2])
    assert argv[argv.index("--session-id") + 1] == s.id
    assert "You were restarted in your lane" in argv[-1] and "Your task was: fix the login" in argv[-1]
    assert system.bus.session(ended.id).state is SessionState.FAILED


def test_a_missing_clone_is_cloned_before_the_fresh_start(system, herdr, ended, monkeypatch):
    import shutil
    cloned = []
    herdr.fails = {ended.id}
    shutil.rmtree(system.launcher.checkout(API))
    monkeypatch.setattr(system.catalogs.repos, "clone", lambda root, repo: cloned.append(repo) or (system.launcher.checkout(repo) / ".git").mkdir(parents=True))
    system.lanes.bring_up(ended.address, wait=True)
    assert cloned == [API] and system.bus.live_at(ended.address)


def test_a_message_to_a_known_lane_with_no_agent_is_held_and_brings_it_up(system, herdr, ended):
    out = system.messaging.send(SEAN, "message", {"to": ended.address, "text": "carry on"})
    assert "held" in out
    import time
    for _ in range(50):
        if system.bus.live_at(ended.address):
            break
        time.sleep(0.05)
    assert system.bus.live_at(ended.address)
    assert [m.body["text"] for m in system.bus.pending(ended.address)] == ["carry on"]


def test_resume_brings_a_lane_back_up_and_is_refused_while_it_runs(system, herdr, ended):
    system.messaging.send(SEAN, "resume", {"to": ended.address})
    import time
    for _ in range(50):
        if system.bus.live_at(ended.address):
            break
        time.sleep(0.05)
    with pytest.raises(Refused, match="already has an agent running"):
        system.messaging.send(SEAN, "resume", {"to": ended.address})


def test_an_existing_worktree_is_adopted_as_a_lane_and_comes_up_fresh_when_messaged(system, herdr, tmp_path):
    import subprocess
    checkout = system.launcher.checkout(API)
    path = system.launcher.worktree(API, "old/work")
    subprocess.run(["git", "-C", str(checkout), "worktree", "add", "-q", "-b", "old/work", str(path)], check=True)
    out = system.messaging.send(SEAN, "adopt", {"type": "free", "key": "old/work", "repo": API, "task": "finish the old work"})
    assert out == {"adopted": "acme/api@old/work"}
    rec = system.bus.lane("acme/api@old/work")
    assert rec.adopted and not rec.is_live and rec.cwd == str(path)
    with pytest.raises(Refused, match="already knows"):
        system.messaging.send(SEAN, "adopt", {"type": "free", "key": "old/work", "repo": API, "task": "x"})
    system.launcher.launches = True
    system.lanes.bring_up("acme/api@old/work", wait=True)
    s = system.bus.live_at("acme/api@old/work")
    assert len(herdr.relaunched) == 1 and "--resume" not in typed(herdr.relaunched[0][2])
    assert "You were given this lane" in typed(herdr.relaunched[0][2])[-1] and system.bus.find(id=rec.id) is None and not s.adopted


def test_adopting_needs_the_worktree_at_its_lane_place(system):
    with pytest.raises(Refused, match="no worktree of acme/api on branch nowhere"):
        system.messaging.send(SEAN, "adopt", {"type": "free", "key": "nowhere", "repo": API, "task": "x"})
