import argparse
import json

import pytest

from coordinator import agents, cli, herdr, messages, watch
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
    cli.cmd_brief(argparse.Namespace(effort="conv", agent="conv-pages", limit=500))
    result = json.loads(capsys.readouterr().out)
    assert result["status"] == "reaped" and "waiting for review" in result["said"]
    with pytest.raises(SystemExit, match="reaped"):
        cli.cmd_choose(argparse.Namespace(effort="conv", agent="conv-pages", option="1"))
    assert state["started"] is None


def test_watcher_shows_a_reaped_agent_as_reaped(reaped, monkeypatch, capsys):
    state, effort = reaped
    snap = {"agents": [], "panes": [{"pane_id": "w2:p3"}], "workspaces": []}
    monkeypatch.setattr(herdr, "snapshot", lambda: snap)
    monkeypatch.setattr(herdr, "space_names", lambda s: {})
    monkeypatch.setattr(agents, "flush_all", lambda: {})
    after = watch.roster_step(effort, {"conv-pages": "idle"})
    assert after == {"conv-pages": "reaped"}
    line = capsys.readouterr().out
    assert "status=reaped" in line and "gone" not in line
    snap["panes"] = []
    assert watch.roster_step(effort, after) == {}
    assert "status=gone" in capsys.readouterr().out


def test_the_maintainer_session_is_kept_from_the_reaper(reaped, tmp_path, monkeypatch):
    state, effort = reaped
    monkeypatch.setattr(cli, "KEEP", tmp_path / "keep")
    state["live"] = True
    effort.enlist("maintainer", pane_id="w2:p3", cwd=str(tmp_path), kind="claude", role="maintainer")
    assert cli.record_session(effort, "maintainer") == "s-old"
    assert (tmp_path / "keep" / "s-old.role").read_text() == "maintainer\n"
    cli.record_session(effort, "conv-pages")
    assert [p.name for p in (tmp_path / "keep").iterdir()] == ["s-old.role"]
