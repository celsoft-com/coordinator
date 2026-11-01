import argparse
import json
import subprocess

import pytest

from coordinator import agents, checkout, cli, committer, ending, herdr, identity, landings, plans, readiness, system
from coordinator.effort import Effort
from conftest import approve, inbox

GIT = ["git", "-c", "user.email=a@b", "-c", "user.name=a"]


def git(cwd, *args):
    return subprocess.run([*GIT, "-C", str(cwd), *args], capture_output=True, text=True, check=True).stdout.strip()


@pytest.fixture
def live(tmp_path, monkeypatch):
    """A main checkout with an origin, a worker's worktree with a Plan piece on it, and fakes for mise and Herdr, so land runs for real end to end."""
    origin, main, wt = tmp_path / "origin.git", tmp_path / "main", tmp_path / "wt"
    git(tmp_path, "init", "-q", "--bare", str(origin))
    git(tmp_path, "init", "-q", "-b", "main", str(main))
    (main / "a.txt").write_text("a")
    git(main, "add", "a.txt")
    git(main, "commit", "-q", "-m", "base")
    git(main, "remote", "add", "origin", str(origin))
    git(main, "push", "-q", "origin", "main")
    git(main, "worktree", "add", "-q", "-b", "maint/demo-p1", str(wt))
    (wt / "CLAUDE.md").write_text("new rule")
    git(wt, "add", "CLAUDE.md")
    git(wt, "commit", "-q", "-m", "docs: a rule\n\nPlan demo, piece p1")
    for module in (system, cli, committer, landings):
        monkeypatch.setattr(module, "ROOT", main)
    monkeypatch.setattr(plans, "PLANS", tmp_path / "plans")
    plans.create("demo", "t")

    real = subprocess.run
    mise = []

    def run(cmd, *a, **k):
        if cmd[0] != "mise":
            return real(cmd, *a, **k)
        mise.append(cmd[1:])
        out = json.dumps({"installed": [], "errors": []}) + "\n" if "install" in cmd else ""
        return subprocess.CompletedProcess(cmd, 0, out, "")

    monkeypatch.setattr(checkout.subprocess, "run", run)
    panes = {"w9:p1"}
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: {"pane_id": pane} if pane in panes else None)
    monkeypatch.setattr(ending, "exit_session", lambda pane, *a: panes.discard(pane) or "exited")
    closed = []

    def call(*args):
        if args[:2] == ("pane", "process-info"):
            return {"process_info": {"foreground_processes": [{"name": "zsh"}]}}
        if args[:2] == ("pane", "close"):
            return closed.append(args[2]) or {}
        return real(["git", "-C", str(main), "worktree", "remove", "--force", str(wt)], check=True) and {}

    monkeypatch.setattr(herdr, "call", call)

    identity.launch("coord-x", "coordinator", "x", "overwatch")
    identity.launch("demo-p1", "maintenance", "maintenance:demo", "maintainer")
    work = Effort.open_maintenance("demo")
    work.enlist("demo-p1", pane_id="w9:p1", cwd=str(wt), role="maintenance", mode="worktree:maint/demo-p1", workspace="w9")
    return {"main": main, "origin": origin, "wt": wt, "work": work, "mise": mise, "panes": panes, "base": git(main, "rev-parse", "HEAD"), "closed": closed}


def land(live, capsys, head=None):
    # The Maintainer approves the branch head as it stands unless a test names another, or approved it already.
    if not readiness.approval("demo-p1"):
        approve("demo-p1", live["wt"], head)
    capsys.readouterr()
    cli.cmd_land(argparse.Namespace(effort="maintenance:demo", agent="demo-p1", head=None))
    return json.loads(capsys.readouterr().out)


def land_now(live):
    """The worker's Landing through landings.land itself, approved at its head unless already approved; its result."""
    if not readiness.approval("demo-p1"):
        approve("demo-p1", live["wt"])
    approval = readiness.approval("demo-p1")
    return landings.land("demo-p1", live["work"], live["work"].roster["demo-p1"], approval["head"], approval["commits"])


def test_land_runs_every_step_from_tests_to_retiring_the_worker(live, capsys):
    result = land(live, capsys)
    main, work = live["main"], live["work"]
    assert git(main, "log", "-1", "--format=%s") == "docs: a rule"
    assert ["run", "test"] in live["mise"] and result["install"] == {"installed": [], "errors": []}
    assert result["pushed"] == git(main, "rev-parse", "--short", "HEAD") == git(live["origin"], "rev-parse", "--short", "main")
    assert result["changed"] == ["CLAUDE.md"] and "coord-x" in result["told"]
    # The worker is retired before the files change goes out, so it is never told about a landing it will not see.
    assert "demo-p1" not in result["told"]
    assert "CLAUDE.md" in inbox("coord-x")[-1]
    assert any(e["event"] == "landed" and e.get("piece") == "p1" for e in work.journal(10))
    assert result["retired"] == {"exited": True, "worktree": "removed", "branch": "deleted"}
    assert "demo-p1" not in work.roster and not live["panes"]


class Crash(BaseException):
    """The committer's process dying mid-phase."""


@pytest.mark.parametrize("phase", ["installed", "pushed", "told", "retired"])
def test_a_landing_whose_process_died_past_its_fast_forward_is_finished_by_the_next_server_from_its_phase(live, capsys, monkeypatch, phase):
    from coordinator import bus, landings, runs
    real, calls = landings.PHASE[phase], []

    def crash(record, root):
        raise Crash()

    def lost(kind, **args):
        # The committer's process dies in phase, the server with it, and the CLI's reply is lost; a new server starts.
        monkeypatch.setitem(landings.PHASE, phase, crash)
        with pytest.raises(Crash):
            committer.in_process(live["main"], kind, args)
        monkeypatch.setitem(landings.PHASE, phase, real)
        monkeypatch.setattr(runs, "_alive", lambda pid: False)
        landings.restarted()
        raise bus.Unanswered("the server stopped")

    monkeypatch.setattr(landings, "POLL_SECONDS", 0.01)
    monkeypatch.setattr(committer, "change", lost)
    result = land(live, capsys)
    record = bus.call("landing.get", id=result["landing"])
    assert record["phase"] == "retired" and record["result"] == result
    assert git(live["main"], "log", "-1", "--format=%s") == "docs: a rule" and ["run", "test"] in live["mise"]
    assert result["commits"][0].endswith("docs: a rule") and "coord-x" in result["told"]
    # Told once, logged once, retired once, however far the dead process got.
    assert sum("CLAUDE.md" in m for m in inbox("coord-x")) == 1
    assert [e.get("piece") for e in live["work"].journal(30) if e["event"] == "landed" and e.get("piece")] == ["p1"]
    assert sum(e["event"] == "landed" and bool(e.get("agent")) for e in live["work"].journal(30)) == 1
    assert result["retired"]["branch"] == "deleted" and "demo-p1" not in live["work"].roster


@pytest.mark.parametrize("phase", ["checked", "rebased", "tested"])
def test_a_landing_whose_process_died_before_its_fast_forward_is_refused_as_system_with_main_untouched(live, capsys, monkeypatch, phase):
    from coordinator import bus, landings, runs
    real_change, real = committer.change, landings.PHASE[phase]

    def crash(record, root):
        raise Crash()

    def lost(kind, **args):
        monkeypatch.setitem(landings.PHASE, phase, crash)
        with pytest.raises(Crash):
            committer.in_process(live["main"], kind, args)
        monkeypatch.setitem(landings.PHASE, phase, real)
        monkeypatch.setattr(runs, "_alive", lambda pid: False)
        landings.restarted()
        raise bus.Unanswered("the server stopped")

    monkeypatch.setattr(landings, "POLL_SECONDS", 0.01)
    monkeypatch.setattr(committer, "change", lost)
    with pytest.raises(system.LandError, match=r"^\[system\] its process ended before it fast-forwarded main") as e:
        land(live, capsys)
    assert e.value.kind == "system" and git(live["main"], "log", "-1", "--format=%s") == "base"
    # Not the worker's fault, so its mark and approval stand for the retry, which lands.
    assert readiness.approval("demo-p1")
    monkeypatch.setattr(committer, "change", real_change)
    assert land(live, capsys)["landed"] == "maint/demo-p1"


def test_a_landing_that_fast_forwarded_but_died_before_recording_it_is_finished_not_refused(live, capsys, monkeypatch):
    from coordinator import bus, landings, runs
    real = landings.PHASE["fast-forwarded"]

    def crash(record, root):
        real(record, root)
        raise Crash()

    def lost(kind, **args):
        monkeypatch.setitem(landings.PHASE, "fast-forwarded", crash)
        with pytest.raises(Crash):
            committer.in_process(live["main"], kind, args)
        monkeypatch.setitem(landings.PHASE, "fast-forwarded", real)
        monkeypatch.setattr(runs, "_alive", lambda pid: False)
        landings.restarted()
        raise bus.Unanswered("the server stopped")

    monkeypatch.setattr(landings, "POLL_SECONDS", 0.01)
    monkeypatch.setattr(committer, "change", lost)
    result = land(live, capsys)
    assert result["commits"][0].endswith("docs: a rule") and result["pushed"]


def test_a_landing_whose_process_still_runs_at_server_start_is_left_to_it(live, monkeypatch):
    from coordinator import bus, landings, runs
    approve("demo-p1", live["wt"])
    record = bus.call("landing.open", worker="demo-p1", effort="maintenance:demo", key=live["work"].key,
                      member=live["work"].roster["demo-p1"], head=readiness.approval("demo-p1")["head"], commits=[])
    bus.call("landing.start", id=record["id"], pid=4242)
    alive = {"yes": True}
    monkeypatch.setattr(runs, "_alive", lambda pid: alive["yes"])
    monkeypatch.setattr(landings, "POLL_SECONDS", 0.01)
    landings.restarted()
    import time
    time.sleep(0.1)
    assert not bus.call("landing.get", id=record["id"]).get("ended")
    alive["yes"] = False
    deadline = time.monotonic() + 5
    while not bus.call("landing.get", id=record["id"]).get("ended") and time.monotonic() < deadline:
        time.sleep(0.02)
    assert bus.call("landing.get", id=record["id"])["kind"] == "system"


def test_a_landing_whose_cli_died_before_the_committer_took_it_never_blocks_the_next_land(live, capsys, monkeypatch):
    from coordinator import bus
    real = committer.change

    def killed(kind, **args):
        raise Crash()

    monkeypatch.setattr(committer, "change", killed)
    with pytest.raises(Crash):
        land(live, capsys)
    orphan = bus.call("landing.list", worker="demo-p1")[-1]
    assert not orphan.get("ended") and orphan["pid"] is None
    # Within the grace the committer may still take it, so a second land is refused.
    with pytest.raises(SystemExit):
        land(live, capsys)
    assert not bus.call("landing.get", id=orphan["id"]).get("ended")
    monkeypatch.setattr(committer, "change", real)
    monkeypatch.setattr(landings, "ORPHAN_SECONDS", 0)
    result = land(live, capsys)
    assert result["landing"] != orphan["id"] and git(live["main"], "log", "-1", "--format=%s") == "docs: a rule"
    settled = bus.call("landing.get", id=orphan["id"])
    assert settled["kind"] == "system" and "main is untouched" in settled["refused"]
    # A late committer finds it ended and runs nothing.
    with pytest.raises(bus.Refused, match="already ended"):
        bus.call("landing.start", id=orphan["id"], pid=1)


def test_a_worker_is_never_landed_twice_at_once(live):
    from coordinator import bus
    args = dict(worker="demo-p1", effort="maintenance:demo", key=live["work"].key, member={}, head="h", commits=[])
    first = bus.call("landing.open", **args)
    with pytest.raises(bus.Refused, match=f"demo-p1 is already landing as {first['id']}"):
        bus.call("landing.open", **args)
    with pytest.raises(bus.Refused, match="checked is not its next phase|rebased is not its next phase"):
        bus.call("landing.phase", id=first["id"], phase="rebased", data={})
    bus.call("landing.end", id=first["id"], refused="r", kind="system")
    with pytest.raises(bus.Refused, match="already ended"):
        bus.call("landing.phase", id=first["id"], phase="checked", data={})


def test_land_closes_a_worker_whose_branch_is_already_on_main(live, capsys):
    git(live["main"], "merge", "--ff-only", "-q", "maint/demo-p1")
    (live["main"] / "b.txt").write_text("b")
    git(live["main"], "add", "b.txt")
    git(live["main"], "commit", "-q", "-m", "later")
    result = land(live, capsys)
    assert result["commits"] == [] and "told" not in result and ["run", "test"] not in live["mise"]
    assert result["retired"]["branch"] == "deleted" and "demo-p1" not in live["work"].roster


def test_land_closes_a_released_worker_from_its_bus_record_alone(live, capsys):
    from coordinator import bus, setup
    approve("demo-p1", live["wt"])
    live["work"].discharge("demo-p1")
    bus.call("agent.update", id="demo-p1", cwd=str(live["wt"]), pane="w9:p1")
    setup.end("demo-p1", "released", "released from the Roster")
    result = land(live, capsys)
    # With no Herdr workspace on record, git removes the worktree and the pane, back at its shell, is closed.
    assert result["retired"] == {"exited": True, "worktree": "removed", "pane": "closed", "branch": "deleted"} and not live["wt"].exists()
    assert bus.call("agent.get", id="demo-p1")["lifecycle"] == "retired" and live["closed"] == ["w9:p1"]
    assert any(e.get("piece") == "p1" for e in live["work"].journal(10))


def test_land_refuses_an_agent_neither_on_the_roster_nor_on_the_bus_there(live, capsys):
    with pytest.raises(SystemExit, match="not on maintenance:demo's Roster"):
        cli.cmd_land(argparse.Namespace(effort="maintenance:demo", agent="nobody", head="abc"))


def design_commit(main, text):
    (main / "DESIGN.md").write_text(text)
    git(main, "add", "DESIGN.md")
    git(main, "commit", "-q", "-m", "docs(design): saved")


def test_land_rebases_a_branch_main_moved_past_then_tests_and_fast_forwards(live, capsys):
    git(live["main"], "config", "user.email", "a@b")
    git(live["main"], "config", "user.name", "a")
    design_commit(live["main"], "the Architect saved this")
    result = land(live, capsys)
    main = live["main"]
    assert git(main, "log", "--format=%s", "-2").splitlines() == ["docs: a rule", "docs(design): saved"]
    assert ["run", "test"] in live["mise"] and result["changed"] == ["CLAUDE.md"]
    assert result["retired"]["branch"] == "deleted"


def test_land_that_rebases_names_each_approved_commit_old_to_new_hash_in_its_result_and_journal(live, capsys):
    git(live["main"], "config", "user.email", "a@b")
    git(live["main"], "config", "user.name", "a")
    wt = live["wt"]
    (wt / "b.txt").write_text("b")
    git(wt, "add", "b.txt")
    git(wt, "commit", "-q", "-m", "feat: b")
    # A commit main already has is dropped by the rebase, and says so.
    (wt / "c.txt").write_text("c")
    git(wt, "add", "c.txt")
    git(wt, "commit", "-q", "-m", "feat: c")
    approved = git(wt, "log", "--reverse", "--format=%H", "main..HEAD").splitlines()
    head = approved[-1]
    (live["main"] / "c.txt").write_text("c")
    git(live["main"], "add", "c.txt")
    git(live["main"], "commit", "-q", "-m", "feat: c on main")
    design_commit(live["main"], "the Architect saved this")
    onto = git(live["main"], "rev-parse", "HEAD")
    result = land(live, capsys, head=head)
    landed = git(live["main"], "log", "--reverse", "--format=%H", f"{onto}..HEAD").splitlines()
    rebase = result["rebase"]
    assert rebase["rebased"] and rebase["approved"] == head and rebase["onto"] == onto and rebase["landed_head"] == landed[-1]
    assert set(rebase) == SHAPE
    assert rebase["commits"] == [{"old": approved[0], "new": landed[0], "subject": "docs: a rule"},
                                 {"old": approved[1], "new": landed[1], "subject": "feat: b"},
                                 {"old": approved[2], "new": None, "subject": "feat: c"}]
    assert next(e for e in live["work"].journal(20) if e["event"] == "landed" and e.get("agent"))["rebase"] == rebase


# Every land answers its rebase in this one shape, old and new equal for each commit when nothing moved.
SHAPE = {"rebased", "why", "approved", "landed_head", "onto", "commits"}


def test_land_that_needs_no_rebase_says_so(live, capsys):
    head, onto = git(live["wt"], "rev-parse", "HEAD"), live["base"]
    assert land(live, capsys)["rebase"] == {"rebased": False, "why": "maint/demo-p1 was already on top of main", "approved": head,
                                            "landed_head": head, "onto": onto,
                                            "commits": [{"old": head, "new": head, "subject": "docs: a rule"}]}


def test_land_of_a_branch_already_on_main_says_it_needed_no_rebase(live, capsys):
    head = approve("demo-p1", live["wt"])["head"]
    git(live["main"], "merge", "--ff-only", "-q", "maint/demo-p1")
    assert land(live, capsys)["rebase"] == {"rebased": False, "why": "maint/demo-p1 was already on main", "approved": head,
                                                                "landed_head": head, "onto": head,
                                                                "commits": [{"old": head, "new": head, "subject": "docs: a rule"}]}


def test_land_refuses_a_rebase_that_conflicts_naming_the_files_and_leaves_the_worktree_clean(live, capsys):
    git(live["main"], "config", "user.email", "a@b")
    git(live["main"], "config", "user.name", "a")
    (live["wt"] / "DESIGN.md").write_text("worker's version")
    git(live["wt"], "add", "DESIGN.md")
    git(live["wt"], "commit", "-q", "-m", "docs: worker edit")
    head = git(live["wt"], "rev-parse", "HEAD")
    design_commit(live["main"], "the Architect's version")
    with pytest.raises(system.LandError, match="conflicts in DESIGN.md"):
        land(live, capsys)
    assert git(live["wt"], "status", "--porcelain") == "" and git(live["wt"], "rev-parse", "HEAD") == head
    assert ["run", "test"] not in live["mise"]


def test_an_architect_save_during_a_landings_test_run_waits_so_main_never_moves_under_it(live, capsys, monkeypatch):
    from coordinator import architect, mainlock
    main = live["main"]
    git(main, "config", "user.email", "a@b")
    git(main, "config", "user.name", "a")
    monkeypatch.setitem(committer.CHANGES, "design-save", (*committer.CHANGES["design-save"][:1], 0, committer.CHANGES["design-save"][2]))
    inner, refused = subprocess.run, []

    def run(cmd, *a, **k):
        if cmd[:3] == ["mise", "run", "test"]:
            (main / "DESIGN.md").write_text("mid-landing edit")
            with pytest.raises(architect.SaveError, match="main is held by the Landing of maint/demo-p1 since .*save it again") as e:
                architect.save("mid-landing")
            refused.append(str(e.value))
            (main / "DESIGN.md").unlink()
        return inner(cmd, *a, **k)

    monkeypatch.setattr(checkout.subprocess, "run", run)
    land(live, capsys)
    assert refused and git(main, "log", "-1", "--format=%s") == "docs: a rule"
    with mainlock.hold(main, "next", 0):
        pass


def test_land_waits_for_a_save_holding_main_then_refuses_naming_it(live, capsys, monkeypatch):
    from coordinator import mainlock
    monkeypatch.setitem(committer.CHANGES, "land", (*committer.CHANGES["land"][:1], 0, committer.CHANGES["land"][2]))
    with mainlock.hold(live["main"], "an architect save", 0):
        with pytest.raises(system.LandError, match=r"^\[busy\] main is held by an architect save since .*land again once it is done") as e:
            land(live, capsys)
    assert e.value.kind == "busy"
    assert ["run", "test"] not in live["mise"]


def test_land_clears_ignored_leftovers_of_directories_its_rebase_deleted_before_testing(live, capsys, monkeypatch):
    main, wt = live["main"], live["wt"]
    git(main, "config", "user.email", "a@b")
    git(main, "config", "user.name", "a")
    for name in ("old/jobs/a.py", "kept/b.py", "kept/gone.py", ".gitignore"):
        (main / name).parent.mkdir(parents=True, exist_ok=True)
        (main / name).write_text("__pycache__/\n" if name == ".gitignore" else "x")
    git(main, "add", ".")
    git(main, "commit", "-q", "-m", "add dirs")
    git(wt, "rebase", "-q", "main")
    for leftover in ("old/jobs/__pycache__/a.pyc", "kept/__pycache__/b.pyc"):
        (wt / leftover).parent.mkdir(parents=True)
        (wt / leftover).write_text("pyc")
    git(main, "rm", "-q", "-r", "old", "kept/gone.py")
    git(main, "commit", "-q", "-m", "drop old jobs")
    inner, seen = subprocess.run, {}

    def run(cmd, *a, **k):
        if cmd[:3] == ["mise", "run", "test"]:
            seen.update(old=(wt / "old").exists(), kept=(wt / "kept/__pycache__/b.pyc").exists())
        return inner(cmd, *a, **k)

    monkeypatch.setattr(checkout.subprocess, "run", run)
    land(live, capsys)
    assert seen == {"old": False, "kept": True}


def test_land_takes_only_the_approved_head_and_names_commits_added_after_it(live, capsys):
    approve("demo-p1", live["wt"])
    (live["wt"] / "extra.txt").write_text("unreviewed")
    git(live["wt"], "add", "extra.txt")
    git(live["wt"], "commit", "-q", "-m", "feat: added after ready")
    with pytest.raises(system.LandError, match=r"^\[worker\] .*1 commit\(s\) past the approved head .*feat: added after ready; the Maintainer reviews them"):
        land(live, capsys)
    # A worker refusal clears the mark, and the approval with it.
    assert readiness.approval("demo-p1") is None and "ready" not in identity_record()
    approve("demo-p1", live["wt"], git(live["main"], "commit-tree", "-m", "elsewhere", "HEAD^{tree}"))
    with pytest.raises(system.LandError, match="not the approved .*which is not on the branch"):
        land(live, capsys)
    assert ["run", "test"] not in live["mise"] and git(live["main"], "log", "-1", "--format=%s") == "base"
    assert land(live, capsys)["commits"][0].endswith("feat: added after ready")


def identity_record():
    from coordinator import bus
    return bus.call("agent.get", id="demo-p1")


def test_land_is_refused_without_an_approval_and_a_head_given_must_be_the_approved_one(live, capsys):
    def land_with(head):
        cli.cmd_land(argparse.Namespace(effort="maintenance:demo", agent="demo-p1", head=head))

    with pytest.raises(system.LandError, match=r"^\[system\] demo-p1 has no approval on the bus; its lead approves it with ready_approve"):
        land_with(None)
    head = approve("demo-p1", live["wt"])["head"]
    with pytest.raises(system.LandError, match=r"^\[system\] head 0+ is not the approved head"):
        land_with("0" * 40)
    with pytest.raises(system.LandError, match=r"^\[system\] head abc is not the approved head"):
        land_with("abc")
    # Neither refusal is the worker's, so its mark and approval stand for the retry.
    assert readiness.approval("demo-p1")["head"] == head
    assert git(live["main"], "log", "-1", "--format=%s") == "base"
    capsys.readouterr()
    land_with(head[:9])
    assert git(live["main"], "log", "-1", "--format=%s") == "docs: a rule"


def test_land_refuses_a_branch_that_moves_while_its_tests_run(live, capsys, monkeypatch):
    inner = subprocess.run

    def run(cmd, *a, **k):
        if cmd[:3] == ["mise", "run", "test"]:
            (live["wt"] / "late.txt").write_text("late")
            git(live["wt"], "add", "late.txt")
            git(live["wt"], "commit", "-q", "-m", "late")
        return inner(cmd, *a, **k)

    monkeypatch.setattr(checkout.subprocess, "run", run)
    with pytest.raises(system.LandError, match="moved from .* while its tests ran"):
        land(live, capsys)
    assert git(live["main"], "log", "-1", "--format=%s") == "base"


def test_lands_tests_run_without_the_committers_pythonpath_so_they_import_the_branchs_code(live, capsys, monkeypatch):
    monkeypatch.setenv("PYTHONPATH", str(live["main"] / "src"))
    monkeypatch.setenv("VIRTUAL_ENV", str(live["main"] / ".venv"))
    inner, envs = subprocess.run, []

    def run(cmd, *a, **k):
        if cmd[:3] == ["mise", "run", "test"]:
            envs.append(k.get("env"))
        return inner(cmd, *a, **k)

    monkeypatch.setattr(checkout.subprocess, "run", run)
    land(live, capsys)
    assert envs and all(e is not None and "PYTHONPATH" not in e and "VIRTUAL_ENV" not in e for e in envs)


def test_land_names_a_deleted_role_file_and_skill_as_gone_never_as_ones_to_re_read(live, capsys):
    # The roles-c landing told the Overwatcher to re-read a skill that same landing deleted (FAILURES.md, 2026-11-01).
    main, wt = live["main"], live["wt"]
    gone = ["harness/skills/coordinate/SKILL.md", "roles/coordinator.md"]
    for f in gone:
        (main / f).parent.mkdir(parents=True, exist_ok=True)
        (main / f).write_text("old")
    git(main, "add", *gone)
    git(main, "commit", "-q", "-m", "old briefs")
    git(wt, "rebase", "-q", "main")
    git(wt, "rm", "-q", *gone)
    git(wt, "commit", "-q", "-m", "refactor: drop the old briefs")
    result = land(live, capsys)
    assert result["deleted"] == gone and "coord-x" in result["told"]
    text = inbox("coord-x")[-1]
    assert "Re-read now: CLAUDE.md." in text
    assert f"Deleted, so no longer read: {', '.join(gone)}." in text
