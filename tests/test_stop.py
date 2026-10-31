import argparse
import json

import pytest

from coordinator import agents, cli, herdr, system, watch
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401


@pytest.fixture
def coord(dirs, monkeypatch):  # noqa: F811
    effort = Effort.create("conv", "default")
    effort.update_settings(coordinator_pane="w9:p1", session_id="s-coord")
    state = {"live": True, "dialog": False, "typed": [], "queued": []}
    monkeypatch.setattr(agents.time, "sleep", lambda s: None)
    monkeypatch.setattr(herdr, "agents", lambda: [{"pane_id": "w9:p1", "agent_status": "idle"}] if state["live"] else [])
    monkeypatch.setattr(herdr, "agent_by_pane", lambda p: {"pane_id": p} if state["live"] else None)
    monkeypatch.setattr(agents, "at_prompt", lambda pane: not state["dialog"])

    def prompt(target, text):
        state["typed"].append(text)
        if text == "/exit":
            state["live"] = False

    def send(target, text, hold=0):
        state["queued"].append(text)
        return {"queued": text, "pending": 1}

    monkeypatch.setattr(herdr, "prompt", prompt)
    monkeypatch.setattr(agents, "send", send)
    return state, effort


def test_stop_exits_the_coordinator_and_keeps_its_effort(coord, capsys):
    state, effort = coord
    cli.cmd_stop(argparse.Namespace(slug="conv"))
    result = json.loads(capsys.readouterr().out)
    assert result["stopped"] == "conv" and state["typed"] == ["/exit"] and not state["live"]
    settings = Effort("conv").settings
    assert settings["stopped"] and settings["session_id"] == "s-coord" and (effort.dir / "orders.md").exists()
    assert effort.journal(1)[0]["event"] == "stopped"


def test_stop_holds_exit_while_a_dialog_is_open(coord, capsys):
    state, effort = coord
    state["dialog"] = True
    cli.cmd_stop(argparse.Namespace(slug="conv"))
    result = json.loads(capsys.readouterr().out)
    assert result["held"] == "conv" and state["queued"] == ["/exit"] and state["typed"] == [] and state["live"]


def test_a_stopped_coordinator_gets_no_messages_and_reads_as_requested(coord, capsys):
    state, effort = coord
    cli.cmd_stop(argparse.Namespace(slug="conv"))
    capsys.readouterr()
    assert "stopped on request" in system.tell_coordinator("conv", "update landed")
    assert "stopped on request" in system.answer_decision("conv", "q1", "Push")
    assert state["typed"] == ["/exit"] and state["queued"] == []
    assert watch.coordinator_lines({"conv": "running"}, {"conv": "stopped"}, {}) == ["effort=conv coordinator=stopped was=running requested=yes"]
    cli.cmd_efforts(argparse.Namespace())
    assert json.loads(capsys.readouterr().out)[0]["stopped_by_request"]
