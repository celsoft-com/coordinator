import argparse
import json

import pytest

from coordinator import agents, cli, herdr, system, web
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401


@pytest.fixture
def mac(dirs, tmp_path, monkeypatch):  # noqa: F811
    state = {"live": set(), "started": [], "calls": [], "prompts": []}
    monkeypatch.setattr(herdr, "agent_by_pane", lambda p: {"pane_id": p, "agent_status": "working", "agent_session": {"value": f"s-{p}"}} if p in state["live"] else None)
    monkeypatch.setattr(herdr, "open_worktree", lambda repo, cwd, label: ("w9", f"w9:p{len(state['started']) + 1}"))
    monkeypatch.setattr(herdr, "label_tab", lambda p, label: True)
    monkeypatch.setattr(herdr, "prompt", lambda t, text: state["prompts"].append(text))
    monkeypatch.setattr(herdr, "call", lambda *a: state["calls"].append(a) or {})
    monkeypatch.setattr(cli, "git_root", lambda path: str(tmp_path))
    monkeypatch.setattr(cli, "follow_up", lambda repo: {})

    def start(effort, name, pane, kind, role, resume=None):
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
    live_workers = cli.live_workers
    monkeypatch.setattr(cli, "live_workers", lambda: ["self-contained/sc-p2"])
    cli.cmd_spawn(spawn("sc-p3"))
    assert mac["started"][-1] == ("sc-p3", "maintenance")
    monkeypatch.setattr(cli, "live_workers", lambda: ["self-contained/sc-p2", "self-contained/sc-p3"])
    with pytest.raises(SystemExit, match="2 Maintenance Agents are already running \\(self-contained/sc-p2, self-contained/sc-p3\\)"):
        cli.cmd_spawn(spawn("sc-p4"))
    monkeypatch.setattr(cli, "live_workers", live_workers)
    work.discharge("sc-p3")
    with pytest.raises(SystemExit, match="belongs to a Maintenance Effort"):
        cli.cmd_spawn(argparse.Namespace(**{**vars(spawn("x")), "effort": None}))
    monkeypatch.setattr(system, "land", lambda cwd: {"changed": [], "commits": []})
    monkeypatch.setattr(agents, "end", lambda name, pane: mac["live"].discard(pane))
    capsys.readouterr()
    cli.cmd_land(argparse.Namespace(effort="maintenance:self-contained", agent="sc-p2"))
    result = json.loads(capsys.readouterr().out)
    assert result["retired"]["exited"] and ("worktree", "remove", "--workspace", "w9", "--force") in mac["calls"]
    assert "sc-p2" not in work.roster and work.journal(1)[0]["event"] == "retired"
    cli.cmd_spawn(spawn("sc-p3"))
    assert mac["started"][-1] == ("sc-p3", "maintenance")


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
    assert '<span class="pill s-work">Working: Writing the tool list</span>' in web._effort_view(e, "csrf")
    own.update_member("maintainer", focus="self-contained p2")
    (e,) = [x for x in web.overview() if x["slug"] == "self-contained"]
    assert [a["name"] for a in e["agents"]] == ["maintainer", "sc-p2"]


def test_a_worker_in_a_linked_worktree_reaches_its_card_in_the_main_checkout(tmp_path, monkeypatch, capsys):
    main = tmp_path / "main"
    work = Effort("self-contained", main / "tmp" / "maintenance" / "self-contained")
    work.dir.mkdir(parents=True)
    work.write_json("roster.json", {})
    work.enlist("sc-p2", pane_id="w9:p1", cwd="/w", role="maintenance")
    monkeypatch.setattr(cli, "main_tmp", lambda: main / "tmp")
    monkeypatch.setenv("HERDR_PANE_ID", "w9:p1")
    cli.cmd_doing(argparse.Namespace(text="Tests passing, ready"))
    assert json.loads(capsys.readouterr().out)["agent"] == "sc-p2"
    assert work.roster["sc-p2"]["reported"] == "Tests passing, ready"
