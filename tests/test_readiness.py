import argparse

import pytest

from conftest import approve, inbox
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
    head = repair.ready_check(WORKER)["head"]
    repair.ready_approve(MAINTAINER, "demo-p1", head)
    # The branch moved past its approval (here, past the Guard, which a test does not run).
    (live["wt"] / "late.txt").write_text("late")
    git(live["wt"], "add", "late.txt")
    git(live["wt"], "commit", "-q", "-m", "late")
    with pytest.raises(system.LandError, match=r"^\[worker\] .*1 commit\(s\) past the approved head"):
        cli.cmd_land(argparse.Namespace(effort="maintenance:demo", agent="demo-p1", head=None))
    assert "ready" not in bus.call("agent.get", id="demo-p1") and readiness.approval("demo-p1") is None
    assert any("the land was refused" in m for m in inbox("demo-p1"))


def test_only_a_refusal_of_the_workers_own_branch_lifts_the_mark(live, capsys, monkeypatch):  # noqa: F811
    from coordinator import committer, mainlock
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), worktree=str(live["wt"]), branch="maint/demo-p1")
    head = repair.ready_check(WORKER)["head"]
    repair.ready_approve(MAINTAINER, "demo-p1", head)
    land = argparse.Namespace(effort="maintenance:demo", agent="demo-p1", head=head)
    monkeypatch.setitem(committer.CHANGES, "land", (committer.CHANGES["land"][0], 0, committer.CHANGES["land"][2]))
    with mainlock.hold(live["main"], "an architect save", 0):
        with pytest.raises(system.LandError, match=r"^\[busy\] main is held by an architect save") as busy:
            cli.cmd_land(land)
    (live["main"] / "a.txt").write_text("dirty")
    with pytest.raises(system.LandError, match=r"^\[system\] live checkout has uncommitted changes") as dirty:
        cli.cmd_land(land)
    git(live["main"], "checkout", "a.txt")

    def lost(*a, **k):
        # The reply is lost and the server with it, before the committer ran: the next server refuses the Landing as system.
        from coordinator import landings, runs
        monkeypatch.setattr(runs, "_alive", lambda pid: False)
        landings.restarted()
        raise bus.Unanswered("timed out")

    from coordinator import landings
    monkeypatch.setattr(landings, "POLL_SECONDS", 0.01)
    monkeypatch.setattr(committer, "change", lost)
    with pytest.raises(system.LandError, match=r"^\[system\] its process ended before it fast-forwarded main") as lost_reply:
        cli.cmd_land(land)
    assert (busy.value.kind, dirty.value.kind, lost_reply.value.kind) == ("busy", "system", "system")
    assert bus.call("agent.get", id="demo-p1")["ready"]["head"] == head and readiness.approval("demo-p1")["head"] == head
    assert not any("the land was refused" in m for m in inbox("demo-p1"))


def test_a_refused_land_keeps_its_kind_through_the_committers_process(live):  # noqa: F811
    from coordinator import committer
    approve("demo-p1", live["wt"])
    record = bus.call("landing.open", worker="demo-p1", effort="maintenance:demo", key=live["work"].key, member=live["work"].roster["demo-p1"],
                      head=readiness.approval("demo-p1")["head"], commits=[])
    (live["main"] / "a.txt").write_text("dirty")
    with pytest.raises(bus.Refused, match=r"^\[system\] live checkout") as e:
        committer.in_child(live["main"], "land", {"landing": record["id"]})
    assert bus.call("landing.get", id=record["id"])["kind"] == "system"
    assert system.LandError.of(str(e.value)).kind == "system"
    assert system.LandError.of("the committer's land exited 1").kind == "system"


def test_coord_repair_ready_clear_lifts_the_mark_for_sean(live, monkeypatch, capsys):  # noqa: F811
    import json
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), worktree=str(live["wt"]), branch="maint/demo-p1")
    repair.ready_check(WORKER)
    monkeypatch.setattr(repair, "caller", lambda: None)
    args = cli.parser().parse_args(["repair", "ready_clear", "demo-p1", "a fix first"])
    capsys.readouterr()
    args.fn(args)
    assert json.loads(capsys.readouterr().out)["why"] == "a fix first" and "ready" not in bus.call("agent.get", id="demo-p1")


def test_only_the_workers_lead_approves_it_and_only_at_the_head_it_is_ready_at(live):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), worktree=str(live["wt"]), branch="maint/demo-p1")
    head = git(live["wt"], "rev-parse", "HEAD")
    with pytest.raises(bus.Refused, match="demo-p1 is not marked ready; it runs ready_check"):
        repair.ready_approve(MAINTAINER, "demo-p1", head)
    repair.ready_check(WORKER)
    for caller in (WORKER, {"id": "overwatch", "role": "overwatch", "effort": ""}, {"id": "coord-x", "role": "coordinator", "effort": "x"}):
        with pytest.raises(bus.Refused, match=f"{caller['id']} may not approve demo-p1: only its lead, maintainer"):
            repair.ready_approve(caller, "demo-p1", head)
    with pytest.raises(bus.Refused, match="not a commit in demo-p1's worktree"):
        repair.ready_approve(MAINTAINER, "demo-p1", "0" * 40)
    with pytest.raises(bus.Refused, match=f"marked ready at {head[:12]}, not {live['base'][:12]}"):
        repair.ready_approve(MAINTAINER, "demo-p1", live["base"])
    # A short head names the full one; the approval records it with its commits.
    approval = repair.ready_approve(MAINTAINER, "demo-p1", head[:8])["approval"]
    assert approval["head"] == head and approval["by"] == "maintainer"
    assert [(c["sha"], c["subject"]) for c in approval["commits"]] == [(head, "docs: a rule")] and approval["commits"][0]["patch"]
    assert bus.call("agent.get", id="demo-p1")["ready"]["approval"] == approval == readiness.approval("demo-p1")


def test_anything_that_clears_or_replaces_the_ready_mark_clears_the_approval(live):  # noqa: F811
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), worktree=str(live["wt"]), branch="maint/demo-p1")
    head = repair.ready_check(WORKER)["head"]
    repair.ready_approve(MAINTAINER, "demo-p1", head)
    repair.ready_check(WORKER)
    assert readiness.approval("demo-p1") is None
    repair.ready_approve(MAINTAINER, "demo-p1", head)
    assert repair.ready_clear(MAINTAINER, "demo-p1", "one more test")["cleared"]["approval"]["head"] == head
    assert readiness.approval("demo-p1") is None
    assert any("ready mark (head" in m and "and its approval is cleared" in m for m in inbox("demo-p1"))


def test_the_overwatcher_approves_a_harness_agent_it_leads(live):  # noqa: F811
    identity.launch("harness-x", "harness", "harness:", "overwatch")
    bus.call("agent.update", id="harness-x", cwd=str(live["wt"]), worktree=str(live["wt"]))
    head = git(live["wt"], "rev-parse", "HEAD")
    readiness.mark("harness-x", head)
    overwatch = {"id": "overwatch", "role": "overwatch", "effort": ""}
    assert repair.ready_approve(overwatch, "harness-x", head)["approval"]["by"] == "overwatch"
    with pytest.raises(bus.Refused, match="maintainer may not approve harness-x"):
        repair.ready_approve(MAINTAINER, "harness-x", head)


def test_coord_repair_ready_approve_takes_agent_and_head(live, monkeypatch, capsys):  # noqa: F811
    import json
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), worktree=str(live["wt"]), branch="maint/demo-p1")
    head = repair.ready_check(WORKER)["head"]
    monkeypatch.setattr(repair, "caller", lambda: None)
    args = cli.parser().parse_args(["repair", "ready_approve", "demo-p1", head])
    capsys.readouterr()
    args.fn(args)
    assert json.loads(capsys.readouterr().out)["approval"]["by"] == "system"
