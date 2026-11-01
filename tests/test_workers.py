import argparse
import json

import pytest

from coordinator import agents, bus, cli, ending, herdr, messages, setup, system, web
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401


@pytest.fixture
def mac(dirs, tmp_path, monkeypatch):  # noqa: F811
    state = {"live": set(), "started": [], "calls": [], "prompts": []}
    monkeypatch.setattr(herdr, "agent_by_pane", lambda p: {"pane_id": p, "agent_status": "working", "agent_session": {"value": f"s-{p}"}} if p in state["live"] else None)
    monkeypatch.setattr(herdr, "open_worktree", lambda repo, cwd, label: ("w9", f"w9:p{len(state['started']) + 1}"))
    monkeypatch.setattr(herdr, "label_tab", lambda p, label: True)
    monkeypatch.setattr(herdr, "prompt", lambda t, text: state["prompts"].append(text))
    real_brief = messages.brief
    monkeypatch.setattr(messages, "brief", lambda agent, text: state["prompts"].append(text) or real_brief(agent, text))
    monkeypatch.setattr(herdr, "call", lambda *a: state["calls"].append(a) or {})
    monkeypatch.setattr(setup, "git_root", lambda path: str(tmp_path))
    monkeypatch.setattr(cli, "follow_up", lambda repo: {})

    def start(effort, name, pane, kind, role, resume=None, **where):
        state["started"].append((name, role))
        state["live"].add(pane)

    monkeypatch.setattr(cli, "start_in_pane", start)

    class Done:
        stdout = f"{tmp_path}/worktrees/maint/self-contained-p2\n"
        returncode = 0

    monkeypatch.setattr(cli.subprocess, "run", lambda *a, **k: Done())
    return state


def spawn(name):
    return argparse.Namespace(effort="maintenance:self-contained", repo=".", worktree=f"maint/{name}", base=None, role="maintenance",
                              for_agent=None, name=name, kind="claude", brief="roles/maintenance.md")


def test_the_maintainer_runs_at_most_two_maintenance_agents_and_each_retires_after_landing(mac, monkeypatch, capsys):
    cli.cmd_spawn(spawn("sc-p2"))
    assert mac["started"] == [("sc-p2", "maintenance")] and "Maintenance Agent" in mac["prompts"][0]
    work = Effort.maintenance("self-contained")
    assert work.roster["sc-p2"]["workspace"] == "w9" and work.roster["sc-p2"]["role"] == "maintenance"
    cli.cmd_spawn(spawn("sc-p3"))
    assert mac["started"][-1] == ("sc-p3", "maintenance") and cli.live_workers() == ["sc-p2", "sc-p3"]
    with pytest.raises(SystemExit, match="the maintenance slot is full \\(sc-p2, sc-p3\\)"):
        cli.cmd_spawn(spawn("sc-p4"))
    assert bus.call("agent.get", id="sc-p4") is None
    cli.cmd_release(argparse.Namespace(effort="maintenance:self-contained", agent="sc-p3"))
    # Release leaves its Claude running, so it keeps its place: this is how a third and fourth worker got started.
    assert bus.call("agent.get", id="sc-p3")["lifecycle"] == "released" and cli.live_workers() == ["sc-p2", "sc-p3"]
    with pytest.raises(SystemExit, match="the maintenance slot is full \\(sc-p2, sc-p3\\)"):
        cli.cmd_spawn(spawn("sc-p4"))
    mac["live"].discard(bus.call("agent.get", id="sc-p3")["pane"])
    assert cli.live_workers() == ["sc-p2"]
    with pytest.raises(SystemExit, match="belongs to a Maintenance Effort"):
        cli.cmd_spawn(argparse.Namespace(**{**vars(spawn("x")), "effort": None}))
    monkeypatch.setattr(system, "land", lambda cwd, since=None: {"changed": [], "commits": []})
    monkeypatch.setattr(ending, "exit_session", lambda pane, *a: mac["live"].discard(pane) or "exited")
    capsys.readouterr()
    cli.cmd_land(argparse.Namespace(effort="maintenance:self-contained", agent="sc-p2"))
    result = json.loads(capsys.readouterr().out)
    assert result["retired"]["exited"] and ("worktree", "remove", "--workspace", "w9", "--force") in mac["calls"]
    assert "sc-p2" not in work.roster and {e["event"] for e in work.journal(2)} == {"retired", "landed"}
    assert bus.call("agent.get", id="sc-p2")["lifecycle"] == "retired" and cli.live_workers() == []
    cli.cmd_spawn(spawn("sc-p3"))
    assert mac["started"][-1] == ("sc-p3", "maintenance") and cli.live_workers() == ["sc-p3"]


def test_a_workers_card_shows_its_real_herdr_state_and_its_own_short_status(mac, monkeypatch, capsys):
    cli.cmd_spawn(spawn("sc-p2"))
    pane = Effort.maintenance("self-contained").roster["sc-p2"]["pane_id"]
    monkeypatch.setenv("HERDR_PANE_ID", pane)
    cli.cmd_doing(argparse.Namespace(text="Writing the tool list"))
    assert json.loads(capsys.readouterr().out.splitlines()[-1])["agent"] == "sc-p2"
    snap = {"agents": [{"pane_id": pane, "agent_status": "working", "agent_session": {"value": "s1"}, "cwd": "/w"}], "workspaces": [], "tabs": [], "panes": []}
    monkeypatch.setattr(herdr, "snapshot", lambda: snap)
    monkeypatch.setattr(herdr, "space_names", lambda s: {})
    own = Effort.overwatch()
    own.enlist("maintainer", pane_id="w0:p9", cwd="/m", role="maintainer", focus="throttle")
    (e,) = [x for x in web.overview() if x["slug"] == "self-contained"]
    assert [a["name"] for a in e["agents"]] == ["sc-p2"] and e["coordinator"] is None
    assert '<span class="pill s-work">working: Writing the tool list</span>' in web._effort_view(e, "csrf")
    own.update_member("maintainer", focus="self-contained p2")
    (e,) = [x for x in web.overview() if x["slug"] == "self-contained"]
    assert [a["name"] for a in e["agents"]] == ["maintainer", "sc-p2"]


def test_a_worker_in_a_linked_worktree_reaches_its_card_on_the_one_bus(tmp_path, monkeypatch, capsys):
    work = Effort.maintenance("self-contained")
    work.enlist("sc-p2", pane_id="w9:p1", cwd="/w", role="maintenance")
    monkeypatch.setenv("HERDR_PANE_ID", "w9:p1")
    cli.cmd_doing(argparse.Namespace(text="Tests passing, ready"))
    assert json.loads(capsys.readouterr().out)["agent"] == "sc-p2"
    assert work.roster["sc-p2"]["reported"] == "Tests passing, ready"


def test_a_running_maintenance_agent_still_relaunches_in_place_and_revives(mac, monkeypatch):
    # Rotation, revive, and a restart start a slotted agent again in its own pane through agent.launch, never agent.request,
    # so the Slot's refusal of an agent out of its Lifecycle whose Claude still runs never touches them.
    from coordinator import identity
    cli.cmd_spawn(spawn("sc-p2"))
    cli.cmd_spawn(spawn("sc-p3"))
    pane = bus.call("agent.get", id="sc-p2")["pane"]
    identity.launch("sc-p2", "maintenance", "maintenance:self-contained", "maintainer", pane=pane)
    identity.claim("sc-p2", "s-1")
    assert bus.call("agent.get", id="sc-p2")["lifecycle"] == "running"
    # Rotation's relaunch: the same agent, running, in a full Slot, is started again in its pane.
    identity.launch("sc-p2", "maintenance", "maintenance:self-contained", "maintainer", pane=pane)
    identity.claim("sc-p2", "s-2")
    assert bus.call("agent.get", id="sc-p2")["lifecycle"] == "running" and bus.call("agent.get", id="sc-p2")["session"] == "s-2"
    # Revive: its pane back at a shell, tell resumes it there.
    mac["live"].discard(pane)
    work = Effort.maintenance("self-contained")
    work.update_member("sc-p2", session="s-2")
    resumed = []
    monkeypatch.setattr(cli, "start_in_pane", lambda e, name, p, kind, role, resume=None, **k: resumed.append((name, p, resume)) or mac["live"].add(p))
    assert cli.revive(work, "sc-p2") == f"s-{pane}" and resumed == [("sc-p2", pane, "s-2")]
    # A second spawn of a live agent is still refused by the Lifecycle check, as before.
    with pytest.raises(bus.Refused, match="sc-p2 is already"):
        bus.call("agent.request", id="sc-p2", role="maintenance", effort="maintenance:self-contained", slot="maintenance")
