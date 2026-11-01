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
    # Every pane a test's setup makes is at its prompt at once; setup.ready's own test shows the wait.
    monkeypatch.setattr(setup, "ready", lambda pane: None)
    # Every pane stays open; setup.stays has its own test.
    monkeypatch.setattr(setup, "STAY_SECONDS", 0)

    class Done:
        stdout = f"{tmp_path}/worktrees/maint/self-contained-p2\n"
        returncode = 0

    monkeypatch.setattr(cli.subprocess, "run", lambda *a, **k: Done())
    Effort.open_maintenance("self-contained")
    return state


def spawn(name):
    return argparse.Namespace(effort="maintenance:self-contained", repo=".", worktree=f"maint/{name}", base=None, role="maintenance",
                              for_agent=None, name=name, kind="claude", task=f"Build piece {name}.")


def test_an_agent_starts_with_its_task_alone_and_never_without_a_task(mac, tmp_path, capsys):
    for task in (None, "", "  "):
        with pytest.raises(SystemExit, match="an agent starts with its Task"):
            cli.cmd_spawn(argparse.Namespace(**{**vars(spawn("sc-p2")), "task": task}))
    # Refused before anything is set up: no slot taken, no pane, no message.
    assert bus.call("agent.get", id="sc-p2") is None and mac["started"] == [] and mac["prompts"] == []
    with pytest.raises(SystemExit, match="not both"):
        cli.cmd_spawn(argparse.Namespace(**{**vars(spawn("sc-p2")), "task_file": str(tmp_path / "t.md")}))
    (tmp_path / "t.md").write_text("Build piece p2 from the file.")
    cli.cmd_spawn(argparse.Namespace(**{**vars(spawn("sc-p2")), "task": None, "task_file": str(tmp_path / "t.md")}))
    cli.cmd_spawn(spawn("sc-p3"))
    assert len(mac["prompts"]) == 2
    assert mac["prompts"] == ["Build piece p2 from the file.", "Build piece sc-p3."]


def test_the_cli_takes_a_task_or_a_task_file_for_spawn():
    args = cli.parser().parse_args(["spawn", ".", "--task", "do it"])
    assert args.task == "do it" and args.task_file is None
    assert cli.parser().parse_args(["spawn", ".", "--task-file", "t.md"]).task_file == "t.md"


def test_the_maintainer_starts_with_a_task(mac, monkeypatch):
    seen = []
    monkeypatch.setattr(cli, "cmd_spawn", seen.append)
    cli.cmd_maintainer(argparse.Namespace(effort=None))
    assert seen[0].task == cli.MAINTAINER_TASK and not hasattr(seen[0], "brief")


def test_the_maintainer_runs_at_most_two_maintenance_agents_and_each_retires_after_landing(mac, monkeypatch, capsys):
    cli.cmd_spawn(spawn("sc-p2"))
    assert mac["started"] == [("sc-p2", "maintenance")] and mac["prompts"] == ["Build piece sc-p2."]
    work = Effort.open_maintenance("self-contained")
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
    from conftest import landed_as
    landed_as(monkeypatch)
    monkeypatch.setattr(ending, "exit_session", lambda pane, *a: mac["live"].discard(pane) or "exited")
    capsys.readouterr()
    cli.cmd_land(argparse.Namespace(effort="maintenance:self-contained", agent="sc-p2", head="abc"))
    result = json.loads(capsys.readouterr().out)
    assert result["retired"]["exited"] and ("worktree", "remove", "--workspace", "w9", "--force") in mac["calls"]
    assert "sc-p2" not in work.roster and {"retired", "landed"} <= {e["event"] for e in work.journal(3)}
    assert bus.call("agent.get", id="sc-p2")["lifecycle"] == "retired" and cli.live_workers() == []
    cli.cmd_spawn(spawn("sc-p3"))
    assert mac["started"][-1] == ("sc-p3", "maintenance") and cli.live_workers() == ["sc-p3"]


def test_a_workers_card_shows_its_real_herdr_state_and_its_own_short_status(mac, monkeypatch, capsys):
    cli.cmd_spawn(spawn("sc-p2"))
    pane = Effort.open_maintenance("self-contained").roster["sc-p2"]["pane_id"]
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
    work = Effort.open_maintenance("self-contained")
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
    work = Effort.open_maintenance("self-contained")
    work.update_member("sc-p2", session="s-2")
    resumed = []
    monkeypatch.setattr(cli, "start_in_pane", lambda e, name, p, kind, role, resume=None, **k: resumed.append((name, p, resume)) or mac["live"].add(p))
    assert cli.revive(work, "sc-p2") == f"s-{pane}" and resumed == [("sc-p2", pane, "s-2")]
    # A second spawn of a live agent is still refused by the Lifecycle check, as before.
    with pytest.raises(bus.Refused, match="sc-p2 is already"):
        bus.call("agent.request", id="sc-p2", role="maintenance", effort="maintenance:self-contained", slot="maintenance")


def test_a_spawn_whose_start_fails_says_why_and_a_retry_needs_no_retire(mac, monkeypatch):
    """2026-11-01: a start that failed after setup left its agent starting, so the next start was refused as already starting."""
    def refused(*a, **k):
        raise herdr.HerdrError("pane w9:p1 was not at its shell prompt after 60 seconds (running mise)")

    fake = cli.start_in_pane
    monkeypatch.setattr(cli, "start_in_pane", refused)
    monkeypatch.setattr(setup, "clear", lambda placed: "its worktree and branch maint/sc-p2 were removed")
    with pytest.raises(SystemExit, match=r"error: sc-p2 did not start: pane w9:p1 was not at its shell prompt .*running mise.*slot is free"):
        cli.cmd_spawn(spawn("sc-p2"))
    assert bus.call("agent.get", id="sc-p2")["lifecycle"] == "failed" and "sc-p2" not in Effort.open_maintenance("self-contained").roster
    monkeypatch.setattr(cli, "start_in_pane", fake)
    cli.cmd_spawn(spawn("sc-p2"))
    assert mac["started"] == [("sc-p2", "maintenance")] and "sc-p2" in Effort.open_maintenance("self-contained").roster


def test_a_spawn_whose_pane_herdr_closes_starts_again_in_a_pane_that_stays(mac, monkeypatch):
    """Follow-Ups coordinator-4 and -5 (2026-10-31): Herdr lost a first spawn's pane right after its Launch Check passed."""
    closed = {"w9:p1"}
    monkeypatch.setattr(herdr, "pane_open", lambda pane: pane not in closed)
    monkeypatch.setattr(setup, "open_checkout", lambda cwd, label: ("w9", "w9:p7"))
    monkeypatch.setattr(herdr, "workspace_of", lambda pane: "w9")
    cli.cmd_spawn(spawn("sc-p2"))
    work = Effort.open_maintenance("self-contained")
    assert mac["started"] == [("sc-p2", "maintenance"), ("sc-p2", "maintenance")]
    assert work.roster["sc-p2"]["pane_id"] == "w9:p7" and bus.call("agent.get", id="sc-p2")["pane"] == "w9:p7"
    assert mac["prompts"] == ["Build piece sc-p2."]
    assert any(e["event"] == "repaned" and e["pane"] == "w9:p7" for e in work.journal(10))


def test_a_spawn_whose_pane_herdr_closes_twice_fails_and_frees_its_slot(mac, monkeypatch):
    monkeypatch.setattr(herdr, "pane_open", lambda pane: False)
    monkeypatch.setattr(setup, "open_checkout", lambda cwd, label: ("w9", "w9:p7"))
    monkeypatch.setattr(herdr, "workspace_of", lambda pane: "w9")
    cleared = []
    monkeypatch.setattr(setup, "clear", lambda placed: cleared.append(placed["pane_id"]) or "its worktree and branch maint/sc-p2 were removed")
    with pytest.raises(SystemExit, match="Herdr closed sc-p2's pane twice"):
        cli.cmd_spawn(spawn("sc-p2"))
    assert cleared == ["w9:p7"] and bus.call("agent.get", id="sc-p2")["lifecycle"] == "failed"
    assert "sc-p2" not in Effort.open_maintenance("self-contained").roster and mac["prompts"] == []
