import argparse

import pytest

from conftest import register
from coordinator import agents, bus, cli, ending, herdr, launch, messages, restart, web
from coordinator.effort import ARCHITECT_AGENT, ARCHITECT_TOKEN, ROOT, Effort

from test_core import dirs  # noqa: F401


@pytest.fixture
def system(dirs, monkeypatch):  # noqa: F811
    state = {"live": {}, "argv": {}, "ended": [], "started": [], "briefs": [], "launched": []}
    monkeypatch.setattr(herdr, "agents", lambda: list(state["live"].values()))
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: state["live"].get(pane))
    monkeypatch.setattr(launch, "claude_argv", lambda pane: state["argv"].get(pane, []))
    monkeypatch.setattr(ending, "exit_session", lambda pane, *a: "absent" if pane not in state["live"] else state["ended"].append(pane) or state["live"].pop(pane) and "exited")
    monkeypatch.setattr(web, "stop", lambda port=web.PORT: {"web": "stopped"})
    monkeypatch.setattr(web, "start", lambda port: {"web": "started"})
    monkeypatch.setattr(messages, "brief", lambda agent, text: state["briefs"].append(agent))
    state["panes"] = {"w1:p1", "w1:p2", "w2:p1"}

    def call(*args):
        if args[:2] == ("pane", "get") and args[2] in state["panes"]:
            return {"pane": {"pane_id": args[2]}}
        raise herdr.HerdrError(f"no {args}")

    monkeypatch.setattr(herdr, "call", call)
    monkeypatch.setattr(restart.setup, "open_checkout", lambda cwd, label: state["started"].append(("new pane", cwd)) or ("w9:t1", "w9:p1"))

    def start_in_pane(effort, name, pane, kind, role, resume=None, **where):
        state["started"].append((name, pane, resume))
        state["live"][pane] = {"pane_id": pane, "agent_session": {"value": resume}}

    monkeypatch.setattr(cli, "start_in_pane", start_in_pane)
    monkeypatch.setattr(cli, "record_session", lambda effort, name: None)
    monkeypatch.setattr(cli, "cmd_launch", lambda args: state["launched"].append((args.slug, args.brief)))
    conv = Effort.create("conv", "default")
    conv.enlist("conv-api", pane_id="w2:p1", cwd="/r/api", repo="/r/api", role="dev")
    register(("overwatch", "overwatch", "", None, "w1:p1"), ("coord-conv", "coordinator", "conv", "overwatch", "w1:p2"),
             ("conv-api", "repo", "conv", "coord-conv", "w2:p1"))
    for pane in ("w1:p1", "w1:p2", "w2:p1"):
        state["live"][pane] = {"pane_id": pane, "agent_session": {"value": "s"}}
        state["argv"][pane] = ["claude", "--mcp-config", "x"]
    return state


def test_shutdown_ends_every_agent_but_the_overwatcher_and_start_brings_each_back(system):
    result = restart.shutdown()
    assert sorted(result["stopped"]) == ["conv-api", "coord-conv"] and sorted(system["ended"]) == ["w1:p2", "w2:p1"]
    assert bus.call("agent.get", id="conv-api")["lifecycle"] == "stopped" and bus.call("agent.get", id="conv-api")["restore"]
    assert bus.call("agent.get", id="overwatch")["lifecycle"] == "running"
    back = restart.start(8787)
    assert sorted(back["back"]) == ["conv-api", "coord-conv"] and not back.get("errors")
    assert system["started"] == [("conv-api", "w2:p1", "s-conv-api")] and system["briefs"] == ["conv-api"]
    assert system["launched"] == [("conv", restart.RESUMED)]
    assert not bus.call("agent.get", id="conv-api")["restore"]


def test_after_a_reboot_bare_restored_and_dead_sessions_come_back_with_their_flags(system):
    system["argv"]["w2:p1"] = ["claude", "--resume", "s-conv-api"]
    del system["live"]["w1:p2"]
    back = restart.restore()
    assert sorted(back["back"]) == ["conv-api", "coord-conv"] and system["ended"] == ["w2:p1"]
    assert system["started"] == [("conv-api", "w2:p1", "s-conv-api")]


def test_seans_stop_and_reaped_agents_stay_as_they_are(system):
    Effort("conv").update_settings(stopped="2026-11-01T00:00:00+00:00")
    bus.call("agent.state", id="conv-api", to="reaped")
    del system["live"]["w1:p2"]
    del system["live"]["w2:p1"]
    back = restart.restore()
    assert back["back"] == {"coord-conv": "stopped by Sean"} and system["started"] == []


def test_start_adopts_agents_running_before_the_bus_knew_them(system):
    Effort("conv").enlist("conv-web", pane_id="w3:p1", cwd="/r/web", repo="/r/web", role="dev")
    system["live"]["w3:p1"] = {"pane_id": "w3:p1", "agent_session": {"value": "s-web"}}
    system["argv"]["w3:p1"] = ["claude", "--mcp-config", "x"]
    assert restart.adopt() == ["conv-web"]
    agent = bus.call("agent.get", id="conv-web")
    assert agent["session"] == "s-web" and agent["lead"] == "coord-conv" and agent["lifecycle"] == "running"


def test_an_agent_whose_pane_is_gone_comes_back_in_a_new_one(system):
    system["panes"].discard("w2:p1")
    del system["live"]["w2:p1"]
    restart.restore()
    assert ("new pane", "/r/api") in system["started"] and ("conv-api", "w9:p1", "s-conv-api") in system["started"]
    assert Effort("conv").roster["conv-api"]["pane_id"] == "w9:p1"


def test_agents_adopted_from_before_the_bus_are_never_restarted_for_lacking_its_flags(system):
    Effort("conv").enlist("conv-web", pane_id="w3:p1", cwd="/r/web", repo="/r/web", role="dev")
    system["live"]["w3:p1"] = {"pane_id": "w3:p1", "agent_session": {"value": "s-web"}}
    system["argv"]["w3:p1"] = ["claude", "--model", "opus"]
    system["panes"].add("w3:p1")
    assert restart.adopt() == ["conv-web"]
    assert "conv-web" not in restart.restore()["back"] and "w3:p1" not in system["ended"]


def test_a_restart_brings_the_architect_back_as_a_fresh_session_never_resumed(system, monkeypatch):
    monkeypatch.setattr(cli, "follow_up", lambda repo: {})
    monkeypatch.setattr(herdr, "label_tab", lambda pane, label: True)
    Effort.architect().enlist(ARCHITECT_AGENT, pane_id="w1:p3", cwd=str(ROOT), repo=str(ROOT), role="architect", brief="roles/architect.md")
    register((ARCHITECT_AGENT, "architect", ARCHITECT_TOKEN, "overwatch", "w1:p3"))
    # A reboot ended its Session: the bus still has it running, its pane gone.
    back = restart.restore()
    assert back["back"][ARCHITECT_AGENT] == "w9:p1" and not back.get("errors")
    assert (ARCHITECT_AGENT, "w9:p1", None) in system["started"] and ARCHITECT_AGENT in system["briefs"]
    history = [h["state"] for h in bus.call("agent.get", id=ARCHITECT_AGENT)["history"]]
    assert history[-2:] == ["exited", "setting-up"] and Effort.architect().roster[ARCHITECT_AGENT]["pane_id"] == "w9:p1"


def test_the_overwatcher_restarts_in_place_once_its_turn_ends(system, monkeypatch):
    calls = []
    monkeypatch.setattr(restart.subprocess, "Popen", lambda argv, **kw: calls.append((argv, kw)))
    queued = restart.overwatcher_later()
    assert queued["pane"] == "w1:p1" and queued["session"] == "s-overwatch"
    argv, kw = calls[0]
    assert "overwatcher_now('w1:p1', 's-overwatch')" in argv[-1] and kw["start_new_session"] and "COORD_AGENT_TOKEN" not in kw["env"]
    # Its output goes to a log under tmp/, never DEVNULL, so a restart that dies leaves a trace.
    assert kw["stdout"].name == str(restart.RESTART_LOG) and kw["stderr"] == restart.subprocess.STDOUT
    assert queued["log"] == str(restart.RESTART_LOG) and "restarting the Overwatcher in w1:p1" in restart.RESTART_LOG.read_text()
    states = iter(["working", "working", "idle"])
    started = []
    monkeypatch.setattr(agents, "status", lambda pane: next(states))
    monkeypatch.setattr(agents, "at_prompt", lambda pane: True)
    monkeypatch.setattr(herdr, "start_agent", lambda name, pane, kind, args, force=False: started.append((name, pane, args, force)))
    assert restart.overwatcher_now("w1:p1", "s-overwatch", sleep=lambda s: None) == "w1:p1"
    assert system["ended"] == ["w1:p1"] and started[0][0:2] == ("overwatch", "w1:p1") and started[0][3]
    assert started[0][2][-2:] == ["--resume", "s-overwatch"] and system["briefs"] == ["overwatch"]


def test_an_overwatcher_restart_that_cannot_happen_is_raised_as_a_failure(system, monkeypatch):
    monkeypatch.setattr(agents, "status", lambda pane: "working")
    with pytest.raises(agents.AgentError, match="did not end"):
        restart.overwatcher_now("w1:p1", "s-overwatch", wait=0, sleep=lambda s: None)
    assert any("restarting the Overwatcher in place failed" in f["text"] for f in bus.call("failures"))
