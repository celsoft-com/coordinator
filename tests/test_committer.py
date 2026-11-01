import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import REAL_STATUS
from coordinator import architect, bus, busserver, committer, identity, mainlock, server
from coordinator.effort import ARCHITECT_AGENT, ARCHITECT_TOKEN, Effort

GIT = ["git", "-c", "user.email=a@b", "-c", "user.name=a"]
SRC = Path(committer.__file__).resolve().parents[1]


def git(cwd, *args):
    return subprocess.run([*GIT, "-C", str(cwd), *args], capture_output=True, text=True, check=True).stdout.strip()


@pytest.fixture
def main(tmp_path, monkeypatch):
    root = tmp_path / "main"
    git(tmp_path, "init", "-q", "-b", "main", str(root))
    git(root, "config", "user.email", "a@b")
    git(root, "config", "user.name", "a")
    (root / "DESIGN.md").write_text("# Design\n")
    git(root, "add", "DESIGN.md")
    git(root, "commit", "-q", "-m", "base")
    monkeypatch.setattr(committer, "ROOT", root)
    monkeypatch.setattr(architect, "ROOT", root)
    return root


def test_a_change_runs_in_a_process_of_its_own_holding_main(main, tmp_path, monkeypatch):
    (main / "DESIGN.md").write_text("# Design\n\nSaved by the child.\n")
    saved = committer.in_child(main, "design-save", {"message": "from the child"}, None)
    assert git(main, "log", "-1", "--format=%s") == "docs(design): from the child" and saved["commit"] == git(main, "rev-parse", "--short", "HEAD")
    (main / "DESIGN.md").write_text("# Design\n\nHalf a thought.\n")
    kept = committer.in_child(main, "set-aside", {"into": str(tmp_path / "kept")}, None)
    assert (main / "DESIGN.md").read_text() == "# Design\n\nSaved by the child.\n" and "+Half a thought." in Path(kept).read_text()
    # A change already holding main makes the next wait its kind's wait, then refused naming it.
    monkeypatch.setitem(committer.CHANGES, "set-aside", (committer.CHANGES["set-aside"][0], 0, committer.CHANGES["set-aside"][2]))
    with mainlock.hold(main, "the Landing of maint/x", 0):
        (main / "DESIGN.md").write_text("edit")
        with pytest.raises(bus.Refused, match="main is held by the Landing of maint/x since .*nothing was set aside"):
            committer.in_child(main, "set-aside", {"into": str(tmp_path / "kept")}, None)


def test_only_the_servers_op_runs_a_change(main):
    env = {**os.environ, "PYTHONPATH": str(SRC)}
    env.pop(committer.ENV, None)
    proc = subprocess.run([sys.executable, "-m", "coordinator.committer"], input=json.dumps({"root": str(main), "kind": "set-aside", "args": {"into": "x"}}),
                          capture_output=True, text=True, env=env, cwd=main)
    assert json.loads(proc.stdout) == {"refused": "only the web server's main.change op runs a change to main"}


def test_with_the_server_down_nothing_changes_main(main, monkeypatch):
    (main / "DESIGN.md").write_text("edit")
    monkeypatch.setattr(bus, "_bus", None)
    monkeypatch.setattr(server, "status", REAL_STATUS)
    with pytest.raises(bus.ServerDown):
        committer.change("design-save", message="no server")
    assert (main / "DESIGN.md").read_text() == "edit" and git(main, "log", "-1", "--format=%s") == "base"


def test_an_unknown_change_is_refused(main):
    with pytest.raises(bus.Refused, match="main has no change merge"):
        committer.change("merge")


def test_no_other_module_takes_mains_lock():
    takers = [p.name for p in (SRC / "coordinator").glob("*.py") if "mainlock.hold(" in p.read_text()]
    assert takers == ["committer.py"]


def test_the_overwatcher_sets_aside_or_saves_design_edits_no_architect_owns(main):
    overwatch = identity.launch("overwatch", "overwatch", "", None)
    me = {"id": "overwatch", "role": "overwatch"}
    assert "architect_orphans" in busserver.LOCAL
    with pytest.raises(bus.Refused, match="no unsaved edits"):
        architect.orphans(me)
    (main / "DESIGN.md").write_text("# Design\n\nLeft behind.\n")
    with pytest.raises(bus.Refused, match="only the Overwatcher or Sean"):
        architect.orphans({"id": "maintainer", "role": "maintainer"})
    identity.launch(ARCHITECT_AGENT, "architect", ARCHITECT_TOKEN, "overwatch")
    with pytest.raises(bus.Refused, match="an Architect is running and owns"):
        architect.orphans(me)
    bus.call("agent.state", id=ARCHITECT_AGENT, to="exited", why="gone")
    result = architect.orphans(me)
    assert result["orphans"] == "set-aside" and "+Left behind." in Path(result["kept"]).read_text()
    assert (main / "DESIGN.md").read_text() == "# Design\n"
    (main / "DESIGN.md").write_text("# Design\n\nWorth keeping.\n")
    result = architect.orphans(me, message="keep the layers note")
    assert result["orphans"] == "saved" and git(main, "log", "-1", "--format=%s") == "docs(design): keep the layers note (orphaned edits saved by overwatch)"
    events = [e["event"] for e in Effort.architect().journal(10)]
    assert "design-set-aside" in events and "design-saved" in events
    assert overwatch
