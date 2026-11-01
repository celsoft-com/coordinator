import argparse
import json

import pytest

from conftest import register
from coordinator import activity, agents, bus, cli, ending, herdr, messages, setup, watch
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401


@pytest.fixture
def reaped(dirs, tmp_path, monkeypatch):  # noqa: F811
    effort = Effort.create("conv", "default")
    effort.enlist("conv-pages", pane_id="w2:p3", cwd=str(tmp_path), kind="claude", role="dev", session="s-old")
    state = {"live": False, "started": None, "sent": []}
    agent = lambda: {"pane_id": "w2:p3", "cwd": str(tmp_path), "agent_status": "idle", "agent_session": {"value": "s-old"}}

    def call(*args):
        if args[:2] == ("pane", "get"):
            return {"pane": {"pane_id": "w2:p3"}}
        raise AssertionError(args)

    def start(name, pane_id, kind, args):
        state.update(live=True, started=(name, pane_id, args))

    def send(target, text, expect=None):
        state["sent"].append((target, text, state["live"]))
        return {"sent": 1, "to": target}

    monkeypatch.setattr(herdr, "call", call)
    monkeypatch.setattr(herdr, "agent_by_pane", lambda p: agent() if state["live"] else None)
    monkeypatch.setattr(herdr, "start_agent", start)
    monkeypatch.setattr(messages, "send", send)
    monkeypatch.setattr(agents, "transcript_said", lambda cwd, session: "All tests pass; waiting for review.")
    return state, effort


def test_tell_resumes_a_reaped_agent_before_sending(reaped, capsys):
    state, effort = reaped
    cli.cmd_tell(argparse.Namespace(effort="conv", agent="conv-pages", text=["continue"], expect=None))
    name, pane, args = state["started"]
    assert (name, pane) == ("conv-pages", "w2:p3") and args[args.index("--resume") + 1] == "s-old"
    assert state["sent"] == [("conv-pages", "continue", True)]
    assert json.loads(capsys.readouterr().out)["resumed"] == "s-old"
    assert effort.journal(2)[0]["event"] == "revived"


def test_brief_and_choose_know_a_reaped_agent(reaped, capsys):
    state, effort = reaped
    register(("conv-pages", "repo", "conv", None, "w2:p3"))
    bus.call("agent.state", id="conv-pages", to="reaped", why="idle at its prompt for 60 minutes")
    cli.cmd_brief(argparse.Namespace(effort="conv", agent="conv-pages", limit=500))
    result = json.loads(capsys.readouterr().out)
    assert result["status"] == "reaped" and "waiting for review" in result["said"]
    with pytest.raises(SystemExit, match="reaped"):
        cli.cmd_choose(argparse.Namespace(effort="conv", agent="conv-pages", option="1"))
    assert state["started"] is None


def test_an_agent_that_left_its_pane_unasked_is_exited_never_reaped(reaped, capsys):
    """Follow-Up coordinator-4: an agent whose Claude was gone read as reaped though no Reaper recorded it."""
    state, effort = reaped
    register(("conv-pages", "repo", "conv", None, "w2:p3"))
    bus.call("agent.claim", id="conv-pages", session="s-old")
    cli.cmd_brief(argparse.Namespace(effort="conv", agent="conv-pages", limit=500))
    assert json.loads(capsys.readouterr().out)["status"] == "exited"
    assert bus.call("agent.get", id="conv-pages")["lifecycle"] == "exited"
    with pytest.raises(SystemExit, match="conv-pages is exited"):
        cli.cmd_choose(argparse.Namespace(effort="conv", agent="conv-pages", option="1"))


def test_tell_resumes_an_agent_whose_pane_is_gone_in_a_new_pane(reaped, monkeypatch, capsys):
    """Follow-Ups coordinator-4 and -5: Herdr closed the pane, and tell timed out resuming the agent in it."""
    state, effort = reaped
    monkeypatch.setattr(herdr, "pane_open", lambda pane: pane != "w2:p3")
    monkeypatch.setattr(setup, "open_checkout", lambda cwd, label: ("w2", "w2:p9"))
    monkeypatch.setattr(herdr, "workspace_of", lambda pane: "w2")
    monkeypatch.setattr(setup, "ready", lambda pane: None)
    register(("conv-pages", "repo", "conv", None, "w2:p3"))
    cli.cmd_tell(argparse.Namespace(effort="conv", agent="conv-pages", text=["continue"], expect=None))
    name, pane, args = state["started"]
    assert (name, pane) == ("conv-pages", "w2:p9") and args[args.index("--resume") + 1] == "s-old"
    assert effort.roster["conv-pages"]["pane_id"] == "w2:p9" and bus.call("agent.get", id="conv-pages")["pane"] == "w2:p9"
    assert state["sent"] == [("conv-pages", "continue", True)]


@pytest.fixture
def left_pane(reaped, monkeypatch):
    # Claude has left conv-pages' pane, which is still open.
    snap = {"agents": [], "panes": [{"pane_id": "w2:p3"}], "workspaces": []}
    monkeypatch.setattr(herdr, "snapshot", lambda: snap)
    monkeypatch.setattr(herdr, "space_names", lambda s: {})
    register(("conv-pages", "repo", "conv", None, "w2:p3"))
    return snap, reaped[1]


def test_watcher_shows_a_reaped_agent_as_reaped(left_pane, capsys):
    snap, effort = left_pane
    bus.call("agent.state", id="conv-pages", to="reaped", why="idle at its prompt for 60 minutes")
    after = watch.roster_step(effort, {"conv-pages": "idle"})
    assert after == {"conv-pages": "reaped"}
    line = capsys.readouterr().out
    assert "status=reaped" in line and "gone" not in line
    # Its pane closed after: a pane that is gone is exited, never reaped.
    snap["panes"] = []
    assert watch.roster_step(effort, after) == {"conv-pages": "pane-gone"}
    line = capsys.readouterr().out
    assert "status=exited" in line and "pane=gone" in line and "reaped" not in line


def test_watcher_never_shows_a_worker_being_retired_as_reaped(left_pane, monkeypatch, capsys):
    # 05:07: Landing's retire ended a worker's Claude, and the Watcher printed it as reaped before it went.
    snap, effort = left_pane
    seen = {}

    def exit_session(*a):
        seen["after"] = watch.roster_step(effort, {"conv-pages": "idle"})
        return "exited"

    monkeypatch.setattr(ending, "exit_session", exit_session)
    ending.end("w2:p3", "conv-pages", "retired", "its work landed")
    assert seen["after"] == {"conv-pages": "stopping"}
    assert watch.roster_step(effort, seen["after"]) == {"conv-pages": "retired"}
    assert capsys.readouterr().out == ""
    snap["panes"] = []
    assert watch.roster_step(effort, {"conv-pages": "retired"}) == {}
    assert capsys.readouterr().out.strip() == 'agent=conv-pages status=gone'


def test_watcher_shows_an_unrecorded_exit_as_exited_not_reaped(left_pane, capsys):
    snap, effort = left_pane
    assert watch.roster_step(effort, {"conv-pages": "idle"}) == {"conv-pages": "exited"}
    line = capsys.readouterr().out
    assert "status=exited" in line and "reaped" not in line


def test_watcher_shows_a_running_agent_whose_pane_is_gone_as_exited(left_pane, capsys):
    """Follow-Up coordinator-4: the Watcher said reaped for a pane that was actually gone."""
    snap, effort = left_pane
    snap["panes"] = []
    assert watch.roster_step(effort, {"conv-pages": "idle"}) == {"conv-pages": "pane-gone"}
    line = capsys.readouterr().out.strip()
    assert "status=exited" in line and "pane=gone" in line and "reaped" not in line
    assert activity.watch_line(line) == "conv-pages exited: Herdr closed its pane"
