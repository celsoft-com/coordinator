import argparse
import json
import subprocess
import sys
from pathlib import Path

import pytest

from conftest import with_tools
from coordinator import actions, architect, bus, cli, committer, herdr, identity, launch, recall, roles, routing, setup, system
from coordinator.effort import ARCHITECT_AGENT, ARCHITECT_TOKEN, ROOT, Effort
from test_core import dirs  # noqa: F401
from test_hook import run_role_hook
from test_land import live  # noqa: F401
from test_plans import load_guard
from test_workers import mac  # noqa: F401

GIT = ["git", "-c", "user.email=a@b", "-c", "user.name=a"]
# The real one, kept before the mac fixture stands in for subprocess.run.
RUN = subprocess.run


def git(cwd, *args):
    return RUN([*GIT, "-C", str(cwd), *args], capture_output=True, text=True, check=True).stdout.strip()


def test_the_architect_is_a_role_sean_opens_by_remote_control():
    assert launch.expected("architect") == {"role": "architect", "model": "opus", "remote_control": "architect"}
    assert launch.role_of({"role": "architect"}) == "architect"
    assert launch.claude_args("architect")[2:] == ["--remote-control", "architect", "-n", "architect"]


def test_its_settings_mark_it_so_it_is_never_taken_for_the_overwatcher(dirs):  # noqa: F811
    path = recall.settings_file(Effort.architect(), ARCHITECT_AGENT, "architect")
    assert json.loads(path.read_text())["env"] == {"COORD_ROLE": "architect"}


def test_every_architect_session_rereads_the_design_document_at_start_and_after_compaction(dirs, tmp_path, monkeypatch, capsys):  # noqa: F811
    assert "There is no Design Document yet" in architect.recall(tmp_path)
    (tmp_path / "DESIGN.md").write_text("# Design\n\nOne core server.\n")
    assert architect.recall(tmp_path).endswith("# Design\n\nOne core server.")
    monkeypatch.setattr(architect, "ROOT", tmp_path)
    monkeypatch.setattr(architect.recall, "__defaults__", (tmp_path,))

    def said(*argv):
        monkeypatch.setattr(sys, "argv", ["recall", *argv])
        recall.main()
        return json.loads(capsys.readouterr().out)["hookSpecificOutput"]["additionalContext"]

    assert "One core server." in said(ARCHITECT_TOKEN, ARCHITECT_AGENT, "--start")
    Effort.architect().enlist(ARCHITECT_AGENT, pane_id="w1:p9", cwd=str(ROOT), role="architect", brief=architect.BRIEF)
    after = said(ARCHITECT_TOKEN, ARCHITECT_AGENT, recall.PARTS)
    # Its role file comes from its own part hooks (roles.py), never twice through recall.
    assert "One core server." in after and "You are the Architect" not in after and "You are the Architect" in roles.parts("architect")[0]
    # A Session whose settings predate the part hooks still gets it through recall.
    assert "You are the Architect" in said(ARCHITECT_TOKEN, ARCHITECT_AGENT)
    Effort.create("conv", "default")
    assert "One core server." not in said("conv", "conv-repo", "--start")


def test_the_architect_starts_beside_the_overwatcher_and_never_twice(mac, monkeypatch, capsys):  # noqa: F811
    tabs = iter(range(5, 99))
    monkeypatch.setattr(setup, "open_checkout", lambda cwd, label: (f"w1:t{(n := next(tabs))}", f"w1:p{n}"))
    monkeypatch.setattr(herdr, "bare_shell", lambda pane: pane not in mac["live"])
    started = cli.start_in_pane
    # A real launch moves the agent to starting (identity.launch); the fixture's start does not.
    monkeypatch.setattr(cli, "start_in_pane", lambda e, name, *a, **k: started(e, name, *a, **k) or bus.call("agent.state", id=name, to="starting"))
    cli.out(architect.start(architect.MEETING))
    member = Effort.architect().roster[ARCHITECT_AGENT]
    assert mac["started"] == [(ARCHITECT_AGENT, "architect")] and member["role"] == "architect" and member["mode"] == "main"
    assert member["brief"] == "roles/architect.md" and "You are the Architect" in mac["prompts"][0]
    # With no other Task, the Overwatcher's start is a meeting with Sean, delivered with the brief as one message.
    assert len(mac["prompts"]) == 1 and mac["prompts"][0].endswith(architect.MEETING)
    assert bus.call("agent.get", id=ARCHITECT_AGENT)["slot"] == "architect"
    capsys.readouterr()
    cli.out(architect.start(architect.MEETING))
    assert json.loads(capsys.readouterr().out)["architect"] == "running" and len(mac["started"]) == 1
    ended = []
    monkeypatch.setattr(cli.ending, "exit_session", lambda pane, *a: ended.append(pane) or mac["live"].discard(pane) or "exited")
    cli.cmd_architect_stop(argparse.Namespace())
    assert json.loads(capsys.readouterr().out)["architect"] == "stopped" and ended == ["w1:p5"]
    assert ARCHITECT_AGENT in Effort.architect().roster and Effort.architect().journal(1)[-1]["event"] == "stopped"
    cli.cmd_architect_stop(argparse.Namespace())
    assert json.loads(capsys.readouterr().out)["architect"] == "not running"
    # Started again: a fresh Session in a new tab, its old shell pane closed, briefed only from its brief, never resumed.
    cli.out(architect.start(architect.MEETING))
    result = json.loads(capsys.readouterr().out)
    assert result == {"architect": "started", "pane": "w1:p6", "session": "s-w1:p6", "remote_control": ARCHITECT_AGENT}
    assert ("pane", "close", "w1:p5") in mac["calls"] and Effort.architect().roster[ARCHITECT_AGENT]["pane_id"] == "w1:p6"
    assert mac["prompts"][-1].startswith("You are the Architect") and "resumed" not in mac["prompts"][-1]


def test_architect_start_queues_a_task_and_never_opens_a_meeting(capsys):
    # Only Sean's Start meeting button (or architect_call_meeting) opens an Architect to him (DESIGN.md gap 14).
    with pytest.raises(SystemExit, match="architect_meet"):
        cli.cmd_architect_start(argparse.Namespace(task=[]))
    cli.cmd_architect_start(argparse.Namespace(task=["judge", "gap", "7"]))
    result = json.loads(capsys.readouterr().out)
    assert result["architect"] == "queued" and result["item"] == "w1"
    [item] = bus.call("architect.queue")["waiting"]
    assert item["kind"] == "message" and item["sender"] == "system"
    assert [m["text"] for m in bus.read(["inbox", ARCHITECT_AGENT])] == ["judge gap 7"]
    assert actions.ACTIONS["architect_start"].params[0].name == "task"


def test_a_start_right_after_a_stop_closes_the_old_pane_so_one_pane_is_left(mac, monkeypatch, capsys):  # noqa: F811
    tabs = iter(range(5, 99))
    monkeypatch.setattr(setup, "open_checkout", lambda cwd, label: (f"w1:t{(n := next(tabs))}", f"w1:p{n}"))
    # The old pane is still settling after its exit: no agent there, but not yet a bare shell.
    monkeypatch.setattr(herdr, "bare_shell", lambda pane: False)
    started = cli.start_in_pane
    monkeypatch.setattr(cli, "start_in_pane", lambda e, name, *a, **k: started(e, name, *a, **k) or bus.call("agent.state", id=name, to="starting"))
    monkeypatch.setattr(cli.ending, "exit_session", lambda pane, *a: mac["live"].discard(pane) or "exited")
    cli.out(architect.start(architect.MEETING))
    cli.cmd_architect_stop(argparse.Namespace())
    cli.out(architect.start(architect.MEETING))
    assert ("pane", "close", "w1:p5") in mac["calls"] and Effort.architect().roster[ARCHITECT_AGENT]["pane_id"] == "w1:p6"
    # Whatever the stop did to the Roster, the bus record still names the old pane, and it is closed too.
    cli.cmd_architect_stop(argparse.Namespace())
    Effort.architect().discharge(ARCHITECT_AGENT)
    cli.out(architect.start(architect.MEETING))
    assert ("pane", "close", "w1:p6") in mac["calls"] and Effort.architect().roster[ARCHITECT_AGENT]["pane_id"] == "w1:p7"
    capsys.readouterr()


def test_an_architect_reaped_or_crashed_starts_fresh_and_a_second_one_is_refused_by_the_bus(mac, monkeypatch, capsys):  # noqa: F811
    tabs = iter(range(5, 99))
    monkeypatch.setattr(setup, "open_checkout", lambda cwd, label: (f"w1:t{(n := next(tabs))}", f"w1:p{n}"))
    monkeypatch.setattr(herdr, "bare_shell", lambda pane: pane not in mac["live"])
    started = cli.start_in_pane
    # A real launch moves the agent to starting (identity.launch); the fixture's start does not.
    monkeypatch.setattr(cli, "start_in_pane", lambda e, name, *a, **k: started(e, name, *a, **k) or bus.call("agent.state", id=name, to="starting"))
    architect.start(architect.MEETING)
    # tell found its pane at a shell: the Architect is never brought back for a message (cli.revive), since what is sent
    # to it waits in the Architect Queue; the queue's fresh start moves it on from reaped.
    mac["live"].discard("w1:p5")
    assert cli.revive(Effort.architect(), ARCHITECT_AGENT) is None
    assert bus.call("agent.get", id=ARCHITECT_AGENT)["lifecycle"] == "reaped" and len(mac["started"]) == 1
    assert architect.start(task="Messages (w1) from maintainer.", remote_control=False)["remote_control"] is None
    record = bus.call("agent.get", id=ARCHITECT_AGENT)
    assert record["lifecycle"] == "running" and record["session"] == "s-w1:p6"
    assert [h["state"] for h in record["history"]][-5:-2] == ["reaped", "exited", "setting-up"]
    # A crash nobody asked for is still raised as a Failure before the fresh start.
    mac["live"].discard("w1:p6")
    assert architect.start(architect.MEETING)["pane"] == "w1:p7"
    assert [f["kind"] for f in bus.call("failures") if f["agent"] == ARCHITECT_AGENT] == ["exited"]
    # Rotation would carry a Handoff Note, which is memory beyond the Design Document.
    with pytest.raises(SystemExit, match="never rotated"):
        cli.cmd_rotate(argparse.Namespace(effort=ARCHITECT_TOKEN, agent=ARCHITECT_AGENT, force=False))
    # Out of its Lifecycle while its Claude still runs in its pane, it still holds the Slot: start finds it by its bus
    # record and reports it running, and the bus refuses a second start any other way.
    bus.call("agent.state", id=ARCHITECT_AGENT, to="released")
    Effort.architect().discharge(ARCHITECT_AGENT)
    assert architect.start(architect.MEETING) == {"architect": "running", "pane": "w1:p7", "remote_control": ARCHITECT_AGENT}
    with pytest.raises(bus.Refused, match="architect still runs in its pane w1:p7"):
        bus.call("agent.request", id=ARCHITECT_AGENT, role="architect", effort=ARCHITECT_TOKEN, slot="architect", running=["w1:p7"])
    # Another Agent ID of the role cannot take the Slot either.
    with pytest.raises(bus.Refused, match="the architect slot is full \\(architect\\)"):
        bus.call("agent.request", id="architect-2", role="architect", effort=ARCHITECT_TOKEN, slot="architect", running=["w1:p7"])


def test_an_architect_session_is_never_resumed_by_any_launch():
    with pytest.raises(ValueError, match="never resumed"):
        launch.claude_args("architect", resume="s-old")
    assert launch.claude_args("maintenance", resume="s-old")[-2:] == ["--resume", "s-old"]


def verdict(guard, capsys, tool, **tool_input):
    try:
        guard.guard({"session_id": "s1", "tool_name": tool, "tool_input": tool_input}, guard.role({"session_id": "s1"}))
    except SystemExit:
        pass
    return "deny" if capsys.readouterr().out else "allow"


def test_the_guard_lets_the_architect_edit_only_the_design_document(tmp_path, monkeypatch, capsys):
    guard = load_guard(monkeypatch, tmp_path)
    monkeypatch.setenv("COORD_ROLE", "architect")
    with_tools(ARCHITECT_AGENT, "architect", "architect:")
    assert guard.role({"session_id": "s1"}) == "architect" and guard.ARCHITECT_PATH == architect.DESIGN
    assert verdict(guard, capsys, "Write", file_path=str(tmp_path / "DESIGN.md")) == "allow"
    for path in ("src/coordinator/cli.py", "CLAUDE.md", "roles/architect.md", "tmp/plans/x/plan.json", "docs/DESIGN.md"):
        assert verdict(guard, capsys, "Edit", file_path=str(tmp_path / path)) == "deny", path
    for cmd in ("cat DESIGN.md", "git log --oneline"):
        assert verdict(guard, capsys, "Bash", command=cmd) == "allow", cmd
    for cmd in ("mise run coord -- land maintainer", "mise run coord -- spawn x", "mise run test", "git commit -am x",
                "mise run coord -- architect save x; rm -rf src", "cat DESIGN.md > x", "mise run coord -- inbox",
                # Every action is a bus MCP tool, never the CLI.
                "mise run coord -- architect save tighten the layers", "mise run coord -- --architect report set --state working",
                "mise run coord -- doing Reading Plans", "mise run coord -- plan check web-page"):
        assert verdict(guard, capsys, "Bash", command=cmd) == "deny", cmd
    assert verdict(guard, capsys, "Skill", skill="improve-codebase-architecture") == "allow"
    assert verdict(guard, capsys, "Skill", skill="git-workflow") == "deny"
    assert verdict(guard, capsys, "Artifact", action="delete") == "deny"


def test_the_role_hook_knows_the_architect_by_its_settings_or_its_session(tmp_path):
    project, out = run_role_hook(tmp_path, "s-arch", {"COORD_ROLE": "architect"})
    hooks = project / "tmp" / "hooks"
    assert (hooks / "s-arch.role").read_text().strip() == "architect"
    assert "You are the Architect" in out and "Overwatcher" not in out
    # Herdr restored the pane bare, without its env: the bus knows the Session as the Architect's.
    bus.call("agent.launch", id=ARCHITECT_AGENT, role="architect", effort=ARCHITECT_TOKEN, lead="overwatch")
    bus.call("agent.claim", id=ARCHITECT_AGENT, session="s-bare")
    project, out = run_role_hook(tmp_path, "s-bare")
    assert (hooks / "s-bare.role").read_text().strip() == "architect" and "You are the Architect" in out


def test_saving_commits_the_design_document_alone(tmp_path, dirs, monkeypatch):  # noqa: F811
    git(tmp_path, "init", "-q", "-b", "main")
    git(tmp_path, "config", "user.email", "a@b")
    git(tmp_path, "config", "user.name", "a")
    (tmp_path / "a.txt").write_text("a")
    git(tmp_path, "add", "a.txt")
    git(tmp_path, "commit", "-q", "-m", "base")
    monkeypatch.setattr(committer, "ROOT", tmp_path)
    with pytest.raises(architect.SaveError, match="no changes"):
        architect.save("nothing")
    (tmp_path / "DESIGN.md").write_text("# Design\n")
    (tmp_path / "a.txt").write_text("changed")
    git(tmp_path, "add", "a.txt")
    result = architect.save("first layers")
    assert git(tmp_path, "show", "--name-only", "--format=%s", "HEAD").splitlines() == ["docs(design): first layers", "", "DESIGN.md"]
    assert result["commit"] == git(tmp_path, "rev-parse", "--short", "HEAD") and git(tmp_path, "diff", "--cached", "--name-only") == "a.txt"
    assert Effort.architect().journal(1)[-1]["event"] == "design-saved"


def test_landing_names_unsaved_design_edits_a_running_architect_owns(live):  # noqa: F811
    (live["main"] / "DESIGN.md").write_text("# Design\n")
    git(live["main"], "add", "DESIGN.md")
    git(live["main"], "commit", "-q", "-m", "design")
    (live["main"] / "DESIGN.md").write_text("# Design, edited\n")
    identity.launch(ARCHITECT_AGENT, "architect", ARCHITECT_TOKEN, "overwatch")
    with pytest.raises(system.LandError, match="the Architect has unsaved DESIGN.md edits"):
        system.land(str(live["wt"]))
    (live["main"] / "a.txt").write_text("b")
    with pytest.raises(system.LandError, match="uncommitted changes: DESIGN.md, a.txt"):
        system.land(str(live["wt"]))
    assert (live["main"] / "DESIGN.md").read_text() == "# Design, edited\n"


def test_a_landing_sets_aside_design_edits_no_architect_owns_then_lands(live):  # noqa: F811
    git(live["main"], "config", "user.email", "a@b")
    git(live["main"], "config", "user.name", "a")
    (live["main"] / "DESIGN.md").write_text("# Design\n")
    git(live["main"], "add", "DESIGN.md")
    git(live["main"], "commit", "-q", "-m", "design")
    (live["main"] / "DESIGN.md").write_text("# Design, left by an Architect that ended\n")
    result = system.land(str(live["wt"]))
    assert result["landed"] == "maint/demo-p1" and (live["main"] / "DESIGN.md").read_text() == "# Design\n"
    [entry] = [e for e in Effort.architect().journal(10) if e["event"] == "design-set-aside"]
    assert entry["why"].startswith("orphaned") and "+# Design, left by" in Path(entry["kept"]).read_text()


def test_landed_briefs_skills_and_docs_reach_the_architect():
    for f in ("roles/architect.md", "CLAUDE.md", "GLOSSARY.md", "harness/skills/codebase-design/SKILL.md"):
        assert routing.files_for("architect", [f]) == [f], f
    assert routing.files_for("architect", ["roles/planner.md", "src/coordinator/cli.py"]) == []


def test_the_brief_has_no_dashes_and_names_the_design_document():
    brief = (ROOT / "roles" / "architect.md").read_text()
    assert "—" not in brief and "–" not in brief
    for rule in ("DESIGN.md", "architect save", "never write code", "Push back", "WEB>ARCHITECT:", "mcp__bus__inbox", "mcp__bus__architect_end"):
        assert rule in brief, rule



def test_the_architect_ends_itself_once_saved_after_its_turn_and_the_lifecycle_says_why(mac, tmp_path, monkeypatch, capsys):  # noqa: F811
    tabs = iter(range(5, 99))
    monkeypatch.setattr(setup, "open_checkout", lambda cwd, label: (f"w1:t{(n := next(tabs))}", f"w1:p{n}"))
    monkeypatch.setattr(herdr, "bare_shell", lambda pane: pane not in mac["live"])
    started = cli.start_in_pane
    monkeypatch.setattr(cli, "start_in_pane", lambda e, name, *a, **k: started(e, name, *a, **k) or bus.call("agent.state", id=name, to="starting"))
    git(tmp_path, "init", "-q", "-b", "main")
    (tmp_path / "DESIGN.md").write_text("# Design\n")
    git(tmp_path, "add", "DESIGN.md")
    git(tmp_path, "commit", "-q", "-m", "design")
    monkeypatch.setattr(architect.subprocess, "run", RUN)
    me = {"id": ARCHITECT_AGENT, "role": "architect"}
    with pytest.raises(bus.Refused, match="the Architect is not running"):
        architect.end(me, "Sean said bye", tmp_path)
    architect.start(architect.MEETING)
    bus.call("agent.state", id=ARCHITECT_AGENT, to="running")
    with pytest.raises(bus.Refused, match="only the Architect itself, the Overwatcher, or Sean"):
        architect.end({"id": "maintainer", "role": "maintainer"}, "done", tmp_path)
    (tmp_path / "DESIGN.md").write_text("# Design, edited\n")
    with pytest.raises(bus.Refused, match="DESIGN.md has unsaved edits; save them with `mcp__bus__architect_save`"):
        architect.end(me, "Sean said bye", tmp_path)
    git(tmp_path, "commit", "-q", "-am", "saved")
    # The tool call returns at once; the Session ends only once its turn is over, so its goodbye is never cut off.
    later = []
    monkeypatch.setattr(architect, "background", lambda fn, *a: later.append((fn, a)))
    result = architect.end(me, "Sean said bye", tmp_path)
    assert result["ending"] == ARCHITECT_AGENT and result["why"] == "ended itself: Sean said bye"
    status = {"w1:p5": "working"}
    monkeypatch.setattr(herdr, "agent_by_pane", lambda p: {"pane_id": p, "agent_status": status[p]} if p in status else None)
    monkeypatch.setattr(architect.time, "sleep", lambda s: status.update({"w1:p5": "idle"}))
    ended = []
    monkeypatch.setattr(architect.ending, "exit_session", lambda pane, *a: ended.append((pane, status[pane])) or status.pop(pane) and "exited")
    fn, args = later.pop()
    fn(*args)
    assert ended == [("w1:p5", "idle")]
    record = bus.call("agent.get", id=ARCHITECT_AGENT)
    assert record["lifecycle"] == "stopped" and record["history"][-1]["why"] == "ended itself: Sean said bye"
    assert [h["state"] for h in record["history"]][-2:] == ["stopping", "stopped"]
    assert Effort.architect().journal(1)[-1] | {"at": None} == {"at": None, "event": "ended", "agent": ARCHITECT_AGENT,
                                                                 "why": "ended itself: Sean said bye", "how": "exited"}


def test_the_architect_end_tool_is_on_the_bus_for_the_architect():
    from coordinator import busserver
    assert busserver.LOCAL["architect_end"][2] is architect.end
    assert busserver.LOCAL["architect_end"][1]["required"] == ["why"]


QUIET_NOW = 1793505600.0  # 2026-11-01T04:00:00+00:00


def meeting(seen="2026-11-01T03:49:00+00:00", **extra):
    return {"id": ARCHITECT_AGENT, "role": "architect", "lifecycle": "running", "lifecycle_at": "2026-11-01T03:00:00+00:00",
            "seen": seen, "pane": "w1:p5", "session": "s-architect", **extra}


def at_prompt(status="idle", session="s-architect", ok=True):
    return {"ok": ok, "agents": [{"pane_id": "w1:p5", "agent_status": status, "agent_session": {"value": session}}]}


def test_a_meeting_is_quiet_only_idle_at_its_prompt_and_silent_past_the_quiet_time():
    assert architect.QUIET_SECONDS == 600
    assert architect.quiet(meeting(), at_prompt(), False, QUIET_NOW) == 11
    assert architect.quiet(meeting(), at_prompt("done"), False, QUIET_NOW) == 11
    assert architect.quiet(meeting(seen="2026-11-01T03:51:00+00:00"), at_prompt(), False, QUIET_NOW) is None
    assert architect.quiet(meeting(), at_prompt(), True, QUIET_NOW) is None
    for status in ("working", "blocked"):
        assert architect.quiet(meeting(), at_prompt(status), False, QUIET_NOW) is None
    assert architect.quiet(meeting(dialog={"kind": "question"}), at_prompt(), False, QUIET_NOW) is None
    assert architect.quiet(meeting(lifecycle="starting"), at_prompt(), False, QUIET_NOW) is None
    assert architect.quiet(meeting(), at_prompt(session="s-sean"), False, QUIET_NOW) is None
    assert architect.quiet(meeting(), at_prompt(ok=False), False, QUIET_NOW) is None
    assert architect.quiet(meeting(), {"ok": True, "agents": []}, False, QUIET_NOW) is None


def test_the_server_ends_a_quiet_meeting_but_never_one_with_unsaved_design_edits_or_a_review(tmp_path, monkeypatch):
    from conftest import register

    from coordinator import jobs, mirror
    git(tmp_path, "init", "-q", "-b", "main")
    (tmp_path / "DESIGN.md").write_text("# Design\n")
    git(tmp_path, "add", "DESIGN.md")
    git(tmp_path, "commit", "-q", "-m", "design")
    monkeypatch.setattr(architect.subprocess, "run", RUN)
    register((ARCHITECT_AGENT, "architect", ARCHITECT_TOKEN, "overwatch", "w1:p5"))
    bus.call("agent.state", id=ARCHITECT_AGENT, to="running")
    for key in ("seen", "lifecycle_at"):
        bus.write(["agents", ARCHITECT_AGENT, key], "2026-11-01T03:49:00+00:00")
    live = {"w1:p5": "idle"}
    monkeypatch.setattr(mirror, "view", lambda max_age=None: at_prompt(live.get("w1:p5", "idle")))
    monkeypatch.setattr(mirror, "refresh", lambda: at_prompt(live.get("w1:p5", "idle")))
    monkeypatch.setattr(architect.time, "time", lambda: QUIET_NOW)
    monkeypatch.setattr(herdr, "agent_by_pane", lambda p: {"pane_id": p, "agent_status": live[p]} if p in live else None)
    ended = []
    monkeypatch.setattr(architect.ending, "exit_session", lambda pane, *a: ended.append(pane) or live.pop(pane) and "exited")
    page = Effort.architect()

    (tmp_path / "DESIGN.md").write_text("# Design, edited\n")
    for _ in range(2):
        assert architect.quiet_step(tmp_path) == {"ended": None, "kept": "DESIGN.md has unsaved edits"}
    assert ended == [] and bus.call("agent.get", id=ARCHITECT_AGENT)["lifecycle"] == "running"
    kept = [e for e in page.journal(50) if e["event"] == "quiet-unsaved"]
    assert len(kept) == 1 and "unsaved edits, so it was not ended" in kept[0]["why"]
    git(tmp_path, "commit", "-q", "-am", "saved")

    bus.write(["architect_queue"], {"ids": 1, "items": [{"id": "w1", "kind": "plan", "state": "running", "started": True}]})
    assert architect.quiet_step(tmp_path) == {"ended": None} and ended == []
    bus.write(["architect_queue"], {"ids": 1, "items": [{"id": "w1", "kind": "plan", "state": "done", "started": True}]})

    assert architect.quiet_step(tmp_path) == {"ended": ARCHITECT_AGENT, "minutes": 11}
    assert ended == ["w1:p5"]
    record = bus.call("agent.get", id=ARCHITECT_AGENT)
    assert record["lifecycle"] == "stopped" and record["history"][-1]["why"] == "quiet meeting: waited on Sean 11 minutes"
    assert page.journal(1)[-1] | {"at": None} == {"at": None, "event": "ended", "agent": ARCHITECT_AGENT,
                                                  "why": "quiet meeting: waited on Sean 11 minutes", "how": "exited"}
    assert architect.quiet_step(tmp_path) == {"ended": None}
    assert next(j for j in jobs.registry() if j.name == "quiet-meeting").step is architect.quiet_step
