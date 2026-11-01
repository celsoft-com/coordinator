import argparse

import pytest

from conftest import inbox
from coordinator import bus, cli, identity, readiness, repair, system
from test_core import dirs  # noqa: F401
from test_land import git, live  # noqa: F401

WORKER = {"id": "demo-p1", "role": "maintenance", "effort": "maintenance:demo"}
MAINTAINER = {"id": "maintainer", "role": "maintainer", "effort": ""}


def bash(command, cwd="/w"):
    return {"tool_name": "Bash", "tool_input": {"command": command}, "cwd": cwd}


@pytest.mark.parametrize("command", [
    "git rebase main", "git cherry-pick abc", "git -C /w commit -m x", "cd /w && git checkout -b other", "git reset --hard HEAD~1",
    "git stash push -u -m x", "git add a.txt", "git branch -D x", "FOO=1 git merge main", "git status; git pull", "git worktree remove /w",
])
def test_a_git_command_that_changes_the_branch_or_tree_is_found(command):
    assert readiness.changing_git(command)


@pytest.mark.parametrize("command", [
    "git status", "git log --oneline main..HEAD", "git -C /w diff --stat", "git show HEAD", "git rev-parse HEAD", "git branch --show-current",
    "git stash list", "git worktree list", "git config --get user.name", "ls && git log -1 | cat", "mise run test", "echo 'git rebase'",
])
def test_a_git_read_or_no_git_at_all_is_not(command):
    assert not readiness.changing_git(command)


def test_an_edit_counts_only_inside_the_worktree(tmp_path):
    wt = tmp_path / "wt"
    wt.mkdir()
    assert readiness.change({"tool_name": "Edit", "tool_input": {"file_path": str(wt / "a.py")}}, str(wt))
    assert readiness.change({"tool_name": "Write", "tool_input": {"file_path": "b.py"}, "cwd": str(wt)}, str(wt))
    assert not readiness.change({"tool_name": "Write", "tool_input": {"file_path": str(tmp_path / "scratch.md")}}, str(wt))
    assert not readiness.change({"tool_name": "Read", "tool_input": {"file_path": str(wt / "a.py")}}, str(wt))


def test_a_passing_ready_check_freezes_the_worktree_until_its_lead_clears_it(live, monkeypatch):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), worktree=str(live["wt"]), branch="maint/demo-p1")
    monkeypatch.setenv("COORD_AGENT_ID", "demo-p1")
    rebase, edit = bash("git rebase main", str(live["wt"])), {"tool_name": "Edit", "tool_input": {"file_path": str(live["wt"] / "a.txt")}}
    assert identity.refusal(rebase) is None
    # The lead checking it marks nothing: only the worker's own report freezes it.
    repair.ready_check(MAINTAINER, "demo-p1")
    assert identity.refusal(rebase) is None
    head = git(live["wt"], "rev-parse", "HEAD")
    assert repair.ready_check(WORKER)["frozen"]["head"] == head
    why = identity.refusal(rebase)
    assert why and "frozen" in why and head[:12] in why and "`git rebase main`" in why and "ready_clear" in why
    assert identity.refusal(edit) and identity.refusal(bash("git log -1", str(live["wt"]))) is None
    # Only its lead or the Overwatcher lifts it, never the worker, and the worker is told why.
    identity.claim("demo-p1", "s-demo-p1")
    with pytest.raises(bus.Refused, match="may not clear"):
        bus.get().call("agent.unready", auth=(None, "s-demo-p1"), id="demo-p1", why="mine")
    with pytest.raises(bus.Refused, match="may not clear"):
        repair.ready_clear({"id": "coord-x", "role": "coordinator", "effort": "x"}, "demo-p1", "x")
    assert repair.ready_clear(MAINTAINER, "demo-p1", "review asks for a test")["cleared"]["head"] == head
    assert any("cleared" in m and "review asks for a test" in m for m in inbox("demo-p1"))
    assert identity.refusal(rebase) is None
    assert repair.ready_clear(MAINTAINER, "demo-p1", "again")["cleared"] is None


def test_only_the_worker_marks_itself_ready(dirs):  # noqa: F811
    from conftest import register
    register(("maintainer", "maintainer", "", "overwatch"), ("w1", "maintenance", "maintenance:x", "maintainer"))
    with pytest.raises(bus.Refused, match="only w1 marks itself ready"):
        bus.get().call("agent.ready", auth=(None, "s-maintainer"), id="w1", head="abc")
    assert bus.get().call("agent.ready", auth=(None, "s-w1"), id="w1", head="abc")["ready"]["head"] == "abc"


def test_a_refused_land_clears_the_mark_and_tells_the_worker_why(live, capsys):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), worktree=str(live["wt"]), branch="maint/demo-p1")
    repair.ready_check(WORKER)
    with pytest.raises(system.LandError):
        cli.cmd_land(argparse.Namespace(effort="maintenance:demo", agent="demo-p1", since=None, head="0" * 40))
    assert "ready" not in bus.call("agent.get", id="demo-p1")
    assert any("the land was refused" in m for m in inbox("demo-p1"))


def test_coord_repair_ready_clear_lifts_the_mark_for_sean(live, monkeypatch, capsys):  # noqa: F811
    import json
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), worktree=str(live["wt"]), branch="maint/demo-p1")
    repair.ready_check(WORKER)
    monkeypatch.setattr(repair, "caller", lambda: None)
    args = cli.parser().parse_args(["repair", "ready_clear", "demo-p1", "a fix first"])
    capsys.readouterr()
    args.fn(args)
    assert json.loads(capsys.readouterr().out)["why"] == "a fix first" and "ready" not in bus.call("agent.get", id="demo-p1")
