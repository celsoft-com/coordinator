import argparse
import json
import subprocess

import pytest

from coordinator import agents, cli, herdr
from coordinator.effort import Effort

from test_core import dirs  # noqa: F401


def git(*args):
    subprocess.run(["git", *args], check=True, capture_output=True)


@pytest.fixture
def repos(tmp_path):
    main = tmp_path / "pages"
    git("init", "-q", "-b", "main", str(main))
    git("-C", str(main), "-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "init")
    tree = tmp_path / "worktrees" / "platform-conversion"
    git("-C", str(main), "worktree", "add", "-q", "-b", "platform-conversion", str(tree))
    return str(main.resolve()), str(tree.resolve())


def fake_herdr(monkeypatch, workspaces):
    calls = []
    monkeypatch.setattr(herdr, "snapshot", lambda: {"workspaces": workspaces, "agents": [], "tabs": []})
    monkeypatch.setattr(herdr, "create_tab", lambda ws, cwd, label, env: calls.append(("tab", ws, cwd)) or (f"{ws}:t9", f"{ws}:p9"))
    monkeypatch.setattr(herdr, "open_worktree", lambda main, cwd, label: calls.append(("worktree", main, cwd)) or ("w9", "w9:p1"))
    monkeypatch.setattr(herdr, "create_workspace", lambda cwd, label: calls.append(("workspace", cwd)) or ("w8", "w8:p1"))
    return calls


def test_open_checkout_uses_the_repo_workspace(repos, monkeypatch):
    main, tree = repos
    calls = fake_herdr(monkeypatch, [{"workspace_id": "w2B", "worktree": {"checkout_path": tree, "is_linked_worktree": True}}])
    assert cli.open_checkout(tree, "x") == ("w2B:t9", "w2B:p9")
    calls = fake_herdr(monkeypatch, [])
    cli.open_checkout(tree, "x")
    cli.open_checkout(main, "x")
    assert calls == [("worktree", main, tree), ("workspace", main)]


def test_rehome_moves_into_checkout_workspace_and_updates_roster(dirs, repos, monkeypatch, capsys):  # noqa: F811
    _, tree = repos
    effort = Effort.create("conv", "default")
    effort.enlist("conv-pages", pane_id="w2K:p1", cwd=tree, focus="path access points")
    snap = {
        "workspaces": [{"workspace_id": "w2B", "worktree": {"checkout_path": tree, "is_linked_worktree": True}}, {"workspace_id": "w2K"}],
        "agents": [{"pane_id": "w2K:p1", "workspace_id": "w2K"}],
        "tabs": [],
    }
    moves = []
    monkeypatch.setattr(herdr, "snapshot", lambda: snap)
    monkeypatch.setattr(herdr, "call", lambda *a: moves.append(a) or {"move_result": {"pane": {"pane_id": "w2B:p7"}, "closed_workspace_id": "w2K"}})
    monkeypatch.setattr(herdr, "label_tab", lambda pane, label: moves.append(("label", pane, label)))
    monkeypatch.setattr(herdr, "space_name", lambda pane: "cc/pages · platform-conversion")
    cli.cmd_rehome(argparse.Namespace(effort="conv", agent="conv-pages"))
    out = json.loads(capsys.readouterr().out)
    assert (out["pane"], out["space"], out["closed_workspace"]) == ("w2B:p7", "cc/pages · platform-conversion", "w2K")
    assert moves[0] == ("pane", "move", "w2K:p1", "--new-tab", "--workspace", "w2B", "--no-focus")
    assert moves[1] == ("label", "w2B:p7", "conv-pages · path access points")
    assert effort.roster["conv-pages"]["pane_id"] == "w2B:p7"
    snap["agents"] = [{"pane_id": "w2B:p7", "workspace_id": "w2B"}]
    cli.cmd_rehome(argparse.Namespace(effort="conv", agent="conv-pages"))
    assert json.loads(capsys.readouterr().out)["moved"] is False


def test_close_pane_only_closes_bare_shells_it_owns(dirs, monkeypatch, capsys):  # noqa: F811
    effort = Effort.create("conv", "default")
    effort.enlist("conv-pages", pane_id="w2B:p3")
    effort.enlist("conv-api", pane_id="w2C:p1")
    procs = {"w2B:p3": ["zsh"], "w2C:p1": ["claude", "caffeinate"], "w2D:p1": ["zsh"]}
    closed = []

    def call(*args):
        if args[:2] == ("pane", "process-info"):
            return {"process_info": {"foreground_processes": [{"name": n} for n in procs[args[3]]]}}
        closed.append(args[2])
        return {}

    monkeypatch.setattr(herdr, "call", call)
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: None)
    with pytest.raises(SystemExit, match="still running"):
        cli.cmd_close_pane(argparse.Namespace(effort="conv", target="conv-api"))
    with pytest.raises(SystemExit, match="never released"):
        cli.cmd_close_pane(argparse.Namespace(effort="conv", target="w2D:p1"))
    cli.cmd_close_pane(argparse.Namespace(effort="conv", target="w2B:p3"))
    assert closed == ["w2B:p3"] and "conv-pages" not in effort.roster
    effort.discharge("conv-api")
    procs["w2C:p1"] = ["zsh"]
    cli.cmd_close_pane(argparse.Namespace(effort="conv", target="w2C:p1"))
    assert closed == ["w2B:p3", "w2C:p1"]
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: {"pane_id": pane})
    effort.enlist("conv-x", pane_id="w2D:p1")
    with pytest.raises(SystemExit, match="still running"):
        cli.cmd_close_pane(argparse.Namespace(effort="conv", target="conv-x"))


def test_attach_writes_settings_with_auto_memory_off(dirs, tmp_path, monkeypatch, capsys):  # noqa: F811
    from coordinator import recall

    effort = Effort.create("conv", "default")
    snap = {"agents": [{"pane_id": "w2B:p3", "cwd": str(tmp_path), "agent": "claude", "workspace_id": "w2B"}], "workspaces": [], "tabs": []}
    monkeypatch.setattr(herdr, "snapshot", lambda: snap)
    monkeypatch.setattr(herdr, "rename_agent", lambda *a: None)
    monkeypatch.setattr(herdr, "isolate", lambda pane, name: (pane, {"tab_id": "w2B:t3", "label": "x", "moved": False}))
    monkeypatch.setattr(agents, "checkin", lambda name: {"agent": name, "status": "idle"})
    checked = []
    monkeypatch.setattr(cli.launch, "check", lambda *a: checked.append(a) or {"ok": True, "problems": [], "typed": ["/model opus"]})
    cli.cmd_attach(argparse.Namespace(effort="conv", targets=["w2B:p3"], name="conv-pages", role="dev", brief=None))
    assert checked[0][:2] == ("repo", None) and json.loads(capsys.readouterr().out)[0]["launch"]["typed"] == ["/model opus"]
    settings = json.loads(recall.settings_file(effort, "conv-pages", "repo").read_text())
    assert settings["autoMemoryEnabled"] is False and settings["hooks"]["SessionStart"][0]["matcher"] == "compact"


def test_an_agent_attached_to_the_harness_page_is_a_harness_agent_on_the_bus(dirs, tmp_path, monkeypatch, capsys):  # noqa: F811
    from coordinator import bus
    from coordinator.effort import HARNESS_TOKEN

    snap = {"agents": [{"pane_id": "w2Q:p1", "cwd": str(tmp_path), "agent": "claude", "workspace_id": "w2Q"}], "workspaces": [], "tabs": []}
    monkeypatch.setattr(herdr, "snapshot", lambda: snap)
    monkeypatch.setattr(herdr, "rename_agent", lambda *a: None)
    monkeypatch.setattr(herdr, "isolate", lambda pane, name: (pane, {"tab_id": "w2Q:t1", "label": "x", "moved": False}))
    monkeypatch.setattr(agents, "checkin", lambda name: {"agent": name, "status": "idle"})
    monkeypatch.setattr(cli.launch, "check", lambda *a: {"ok": True, "problems": [], "typed": []})
    cli.cmd_attach(argparse.Namespace(effort=HARNESS_TOKEN, targets=["w2Q:p1"], name="harness-attribution", role=None, brief=None))
    assert Effort.harness().roster["harness-attribution"]["role"] == "harness"
    assert bus.call("agent.get", id="harness-attribution")["role"] == "harness"
    assert Effort.create("conv", "default").worker_role == "dev"

