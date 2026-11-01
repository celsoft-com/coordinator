import argparse
import io
import json
import time
from pathlib import Path

import pytest

from coordinator import agents, bus, cli, effort as effort_mod, heartbeat, hook
from coordinator.effort import Effort

PAYLOAD = json.loads((Path(__file__).parent / "data" / "post-ask-user-question.json").read_text())


UP = hook.server.Status(hook.server.UP, "test")
DOWN = hook.server.Status(hook.server.DOWN, "test")


@pytest.fixture
def env(tmp_path, monkeypatch):
    (tmp_path / "archetypes" / "default").mkdir(parents=True)
    (tmp_path / "tmp" / "hooks").mkdir(parents=True)
    monkeypatch.setattr(effort_mod, "EFFORTS", tmp_path / "efforts")
    monkeypatch.setattr(effort_mod, "ARCHETYPES", tmp_path / "archetypes")
    monkeypatch.setattr(hook, "HOOKS", tmp_path / "tmp" / "hooks")
    monkeypatch.setattr(hook.server, "status", lambda: DOWN)
    monkeypatch.setattr(agents, "current_dialog", lambda agent: None)
    # The Status Report check has its own tests; here it would only add a reason to every stop.
    monkeypatch.setattr(hook.reporting, "stale", lambda effort, scope="": None)
    effort = Effort.create("conv", "default")
    effort.add_pending(agent="conv-platform", repo="platform", about="login fix", context="Push it?", choices=["Push, open PR", "Wait"], thread=[], background="b")
    return tmp_path


def run(monkeypatch, capsys, role, event, slug="conv"):
    if role:
        (hook.HOOKS / "s1.role").write_text(role + "\n")
    if slug:
        monkeypatch.setenv("COORD_EFFORT", slug)
    else:
        monkeypatch.delenv("COORD_EFFORT", raising=False)
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({**event, "session_id": "s1"})))
    hook.main()
    out = capsys.readouterr().out
    return json.loads(out) if out else None


def stop(**fields):
    return {"hook_event_name": "Stop", "stop_hook_active": False, **fields}


def test_heartbeat_goes_stale(env, monkeypatch):
    assert not heartbeat.alive("overwatch")
    heartbeat.beat("overwatch")
    assert heartbeat.alive("overwatch")
    later = time.time() + heartbeat.STALE_SECONDS + 1
    monkeypatch.setattr(heartbeat.time, "time", lambda: later)
    assert not heartbeat.alive("overwatch")


def test_coordinator_without_a_live_watcher_is_told_to_start_it(env, monkeypatch, capsys):
    result = run(monkeypatch, capsys, "coordinator", stop())
    assert result["decision"] == "block" and "`mise run coord -- watch`" in result["reason"] and "Monitor tool" in result["reason"]
    assert run(monkeypatch, capsys, "coordinator", stop(stop_hook_active=True)) is None
    heartbeat.beat("watch-conv")
    assert run(monkeypatch, capsys, "coordinator", stop()) is None
    heartbeat.beat("watch-other")
    assert run(monkeypatch, capsys, "coordinator", stop(), slug="other") is None


def test_overwatch_is_told_which_of_its_watchers_to_start(env, monkeypatch, capsys):
    monkeypatch.setattr(hook.server, "status", lambda: UP)
    reason = run(monkeypatch, capsys, "overwatch", stop(), slug=None)["reason"]
    assert "`mise run coord -- overwatch`" in reason and "`mise run coord -- web follow`" in reason
    heartbeat.beat("overwatch")
    reason = run(monkeypatch, capsys, "overwatch", stop(), slug=None)["reason"]
    assert "`mise run coord -- overwatch`" not in reason and "`mise run coord -- web follow`" in reason
    heartbeat.beat("web-follow")
    assert run(monkeypatch, capsys, "overwatch", stop(), slug=None) is None


def test_web_follow_is_required_only_while_the_web_server_runs(env, monkeypatch, capsys):
    monkeypatch.setattr(hook.server, "status", lambda: DOWN)
    reason = run(monkeypatch, capsys, "overwatch", stop(), slug=None)["reason"]
    assert "`mise run coord -- overwatch`" in reason and "web follow" not in reason
    heartbeat.beat("overwatch")
    assert "Watchers" not in run(monkeypatch, capsys, "overwatch", stop(), slug=None)["reason"]


def test_the_overwatcher_is_told_to_start_a_down_web_server_in_its_own_pane(env, monkeypatch, capsys):
    heartbeat.beat("overwatch")
    monkeypatch.setattr(hook.server, "status", lambda: hook.server.Status(hook.server.DOWN, "test", pane="w1:p4"))
    reason = run(monkeypatch, capsys, "overwatch", stop(), slug=None)["reason"]
    assert reason == "Before ending the turn: The web server is down, so no agent can start and the Web Page is dark. Start it again in Herdr pane w1:p4 now: `mise run coord -- web start`."
    # Once per stop, like every other reason, and never to anyone but the Overwatcher.
    assert run(monkeypatch, capsys, "overwatch", stop(stop_hook_active=True), slug=None) is None
    heartbeat.beat("watch-conv")
    assert "web server" not in (run(monkeypatch, capsys, "coordinator", stop()) or {}).get("reason", "")
    monkeypatch.setattr(hook.server, "status", lambda: UP)
    heartbeat.beat("web-follow")
    assert run(monkeypatch, capsys, "overwatch", stop(), slug=None) is None


def test_a_planned_web_restart_is_never_reported_as_down(env, monkeypatch, capsys):
    heartbeat.beat("overwatch")
    heartbeat.beat("web-follow")
    monkeypatch.setattr(hook.server, "status", lambda: hook.server.Status(hook.server.RESTARTING, "test"))
    assert run(monkeypatch, capsys, "overwatch", stop(), slug=None) is None
    monkeypatch.setattr(hook.server, "status", lambda: DOWN)
    assert "The web server is down" in run(monkeypatch, capsys, "overwatch", stop(), slug=None)["reason"]


def test_pause_silences_watcher_reminders_until_resume(env, monkeypatch, capsys):
    cli.cmd_pause(argparse.Namespace(slug=None))
    capsys.readouterr()
    # A down web server is still named while paused: Sean resumes from the Web Page it serves.
    assert run(monkeypatch, capsys, "overwatch", stop(), slug=None)["reason"].startswith("Before ending the turn: The web server is down")
    assert run(monkeypatch, capsys, "coordinator", stop(), slug="conv") is None
    cli.cmd_resume(argparse.Namespace(slug=None))
    capsys.readouterr()
    assert "mise run coord -- watch" in run(monkeypatch, capsys, "coordinator", stop(), slug="conv")["reason"]


def test_answered_decisions_block_even_after_a_stop_hook_continue(env, monkeypatch, capsys):
    heartbeat.beat("watch-conv")
    context = run(monkeypatch, capsys, "coordinator", PAYLOAD | {"tool_response": {**PAYLOAD["tool_response"], "questions": [{**PAYLOAD["tool_response"]["questions"][0], "question": "q1 push it?"}], "answers": {"q1 push it?": "Push, open PR"}}})
    assert "`mcp__bus__resolve` with id q1" in context["hookSpecificOutput"]["additionalContext"]
    for active in (False, True):
        result = run(monkeypatch, capsys, "coordinator", stop(stop_hook_active=active))
        assert result["decision"] == "block" and 'q1: Sean answered "Push, open PR"' in result["reason"] and "watch" not in result["reason"]
    Effort("conv").pop_pending("q1", "pushed")
    assert run(monkeypatch, capsys, "coordinator", stop()) is None


def test_silent_outside_coordinator_and_overwatch_sessions(env, monkeypatch, capsys):
    assert run(monkeypatch, capsys, None, stop()) is None
    assert run(monkeypatch, capsys, "dev", stop()) is None
    assert run(monkeypatch, capsys, "dev", PAYLOAD) is None
    assert run(monkeypatch, capsys, "overwatch", PAYLOAD, slug=None) is None
    assert run(monkeypatch, capsys, "coordinator", stop(), slug=None) is None
    assert Effort("conv").pending["q1"]["thread"] == []


def test_watcher_loops_beat(env, monkeypatch):
    from coordinator import watch, web

    def halt(*args):
        raise KeyboardInterrupt

    monkeypatch.setattr(watch, "roster_step", halt)
    monkeypatch.setattr(watch, "overwatch_step", halt)
    monkeypatch.setattr(watch, "resume", lambda effort: ({}, set()))
    monkeypatch.setattr(Effort, "overwatch", classmethod(lambda cls: Effort("conv")))
    monkeypatch.setattr(web, "tail", halt)
    for loop in (lambda: watch.run(Effort("conv"), 1), lambda: watch.run_overwatch(1), web.follow):
        with pytest.raises(KeyboardInterrupt):
            loop()
    assert all(heartbeat.alive(name) for name in ("watch-conv", "overwatch", "web-follow"))


def test_watcher_loops_ride_out_an_unreachable_bus(env, monkeypatch, capsys):
    # 05:02: a Watcher exited when the bus stayed busy through a server restart; now each prints the error and keeps on.
    import urllib.error
    from coordinator import bus, watch, web
    failures = []

    def flaky(*args):
        if failures:
            raise failures.pop(0)
        raise KeyboardInterrupt

    monkeypatch.setattr(watch.time, "sleep", lambda s: None)
    monkeypatch.setattr(watch, "roster_step", flaky)
    monkeypatch.setattr(watch, "overwatch_step", flaky)
    monkeypatch.setattr(watch, "resume", lambda effort: ({}, set()))
    monkeypatch.setattr(Effort, "overwatch", classmethod(lambda cls: Effort("conv")))
    monkeypatch.setattr(web, "tail", flaky)
    for loop in (lambda: watch.run(Effort("conv"), 1), lambda: watch.run_overwatch(1), web.follow):
        failures[:] = [bus.Busy("the bus is busy"), urllib.error.URLError(ConnectionResetError())]
        with pytest.raises(KeyboardInterrupt):
            loop()
        assert capsys.readouterr().out.count("error=") == 2



def test_watcher_reads_before_their_loop_ride_out_a_restart(env, monkeypatch, capsys):
    # 07:38: the Overwatcher's Watcher crashed at start with bus.Unanswered from its read before the loop, during a web restart.
    from coordinator import bus, watch
    failures = []

    def resume(effort):
        if failures:
            raise failures.pop(0)
        return {}, set()

    def halt(*args):
        raise KeyboardInterrupt

    monkeypatch.setattr(watch.time, "sleep", lambda s: None)
    monkeypatch.setattr(watch, "resume", resume)
    monkeypatch.setattr(watch, "roster_step", halt)
    monkeypatch.setattr(watch, "overwatch_step", halt)
    monkeypatch.setattr(Effort, "overwatch", classmethod(lambda cls: Effort("conv")))
    for loop in (lambda: watch.run(Effort("conv"), 1), lambda: watch.run_overwatch(1)):
        failures[:] = [bus.Busy("the bus is busy"), bus.Unanswered("read: ConnectionResetError")]
        with pytest.raises(KeyboardInterrupt):
            loop()
        assert capsys.readouterr().out.count("error=") == 2


def ask():
    return {"hook_event_name": "PreToolUse", "tool_name": "AskUserQuestion", "tool_input": PAYLOAD["tool_input"]}


def test_a_question_needs_sean_present_or_a_push_first(env, monkeypatch, capsys):
    denied = run(monkeypatch, capsys, "coordinator", ask())["hookSpecificOutput"]
    assert denied["permissionDecision"] == "deny" and "PushNotification" in denied["permissionDecisionReason"]
    run(monkeypatch, capsys, "coordinator", {"hook_event_name": "UserPromptSubmit", "prompt": "<task-notification>\n<event>agent=x</event>"})
    run(monkeypatch, capsys, "coordinator", {"hook_event_name": "UserPromptSubmit", "prompt": "OW>COORD: System update landed."})
    assert run(monkeypatch, capsys, "coordinator", ask()) is not None
    run(monkeypatch, capsys, "coordinator", {"hook_event_name": "PostToolUse", "tool_name": "PushNotification", "tool_input": {"message": "q1"}, "tool_response": {}})
    assert run(monkeypatch, capsys, "coordinator", ask()) is None
    later = time.time() + hook.PUSH_SECONDS + 1
    monkeypatch.setattr(hook.time, "time", lambda: later)
    assert run(monkeypatch, capsys, "coordinator", ask()) is not None
    run(monkeypatch, capsys, "coordinator", {"hook_event_name": "UserPromptSubmit", "prompt": "what is platform doing?"})
    assert run(monkeypatch, capsys, "coordinator", ask()) is None
    assert run(monkeypatch, capsys, "overwatch", ask(), slug=None) is None


def test_every_invocation_is_logged_with_the_state_it_read(env, monkeypatch, capsys):
    heartbeat.beat("watch-conv")
    question = "q1 push it?"
    post = PAYLOAD | {"tool_response": {**PAYLOAD["tool_response"], "questions": [{**PAYLOAD["tool_response"]["questions"][0], "question": question}], "answers": {question: "Push, open PR"}}}
    run(monkeypatch, capsys, "coordinator", post)
    run(monkeypatch, capsys, "coordinator", stop())
    run(monkeypatch, capsys, "dev", stop())
    lines = [json.loads(line) for line in (hook.HOOKS / "hook.log").read_text().splitlines()]
    assert [(e["event"], e.get("tool"), e["answered"], e.get("result")) for e in lines] == [
        ("PostToolUse", "AskUserQuestion", ["q1"], "context"),
        ("Stop", None, ["q1"], "block"),
    ]
    assert lines[1]["stop_hook_active"] is False and lines[1]["session"] == "s1" and "`mcp__bus__resolve` with its id" in lines[1]["says"]


@pytest.mark.parametrize("payload, event", [("post-ask-user-question-message-instead.json", "PostToolUse"), ("post-ask-user-question-denied.json", "PostToolUse"), ("post-ask-user-question-denied.json", "PostToolUseFailure")])
def test_a_message_instead_or_a_denial_means_discuss_not_an_answer(env, monkeypatch, capsys, payload, event):
    heartbeat.beat("watch-conv")
    Effort("conv").add_pending(agent="conv-platform", repo="platform", about="push", context="Push it?", choices=["Push, open PR", "Don't push"], thread=[], background="b")
    data = json.loads((Path(__file__).parent / "data" / payload).read_text()) | {"hook_event_name": event}
    data = json.loads(json.dumps(data).replace("q7 platform repo", "q2 platform repo"))
    context = run(monkeypatch, capsys, "coordinator", data)["hookSpecificOutput"]
    assert context["hookEventName"] == event
    assert context["additionalContext"] == "Sean wants to discuss q2 first: read his message and respond to it. Do not resolve q2; it stays open until the discussion settles."
    assert Effort("conv").pending["q2"]["thread"] == []
    assert run(monkeypatch, capsys, "coordinator", stop()) is None


def run_role_hook(tmp_path, session, env_extra=None):
    import os
    import shutil
    import subprocess
    project = tmp_path / "project"
    (project / ".claude" / "hooks").mkdir(parents=True, exist_ok=True)
    shutil.copy(Path(__file__).parent.parent / ".claude" / "hooks" / "role", project / ".claude" / "hooks" / "role")
    subprocess.run(["git", "init", "-q", str(project)], check=True, capture_output=True)
    bus.read([])  # the hook runs in its own process, which may use this test's bus but never create one
    if not (project / ".venv").exists():
        (project / ".venv").symlink_to(Path(__file__).parent.parent / ".venv")
    env = {k: v for k, v in os.environ.items() if not k.startswith(("COORD_", "HERDR_"))}
    env |= {"CLAUDE_PROJECT_DIR": str(project), "CLAUDE_ENV_FILE": str(tmp_path / "env"), "COORD_BUS_DIR": str(bus.get().path.parent)} | (env_extra or {})
    out = subprocess.run([str(project / ".claude" / "hooks" / "role")], input=json.dumps({"session_id": session, "source": "resume"}),
                         capture_output=True, text=True, env=env, check=True).stdout
    return project, out


def test_a_coordinator_restored_without_its_env_is_still_a_coordinator(tmp_path):
    bus.write(["efforts", "conv"], {"settings": {"slug": "conv", "session_id": "s-coord"}})
    project, out = run_role_hook(tmp_path, "s-coord")
    hooks = project / "tmp" / "hooks"
    assert (hooks / "s-coord.role").read_text().strip() == "coordinator" and (hooks / "s-coord.effort").read_text().strip() == "conv"
    assert "Coordinator for Effort \"conv\"" in out and "export COORD_EFFORT=conv" in (tmp_path / "env").read_text()
    _, out = run_role_hook(tmp_path, "s-other")
    assert (hooks / "s-other.role").read_text().strip() == "overwatch" and not (hooks / "s-other.effort").exists()


def test_hooks_read_the_effort_saved_by_the_role_hook(env, monkeypatch, capsys):
    (hook.HOOKS / "s1.effort").write_text("conv\n")
    (hook.HOOKS / "s1.role").write_text("coordinator\n")
    monkeypatch.delenv("COORD_EFFORT", raising=False)
    monkeypatch.setattr("sys.stdin", io.StringIO(json.dumps({**stop(), "session_id": "s1"})))
    hook.main()
    assert "mise run coord -- watch" in json.loads(capsys.readouterr().out)["reason"]


REPO = Path(__file__).resolve().parents[1]


def test_every_hook_runs_through_the_wrapper_which_uses_the_main_checkouts_landed_code(tmp_path):
    import subprocess
    commands = [h["command"] for groups in json.loads((REPO / ".claude" / "settings.json").read_text())["hooks"].values()
                for g in groups for h in g["hooks"]]
    assert not [c for c in commands if "coordinator.hook" in c]
    main = tmp_path / "main"
    git = lambda *a, cwd=main: subprocess.run(["git", "-C", str(cwd), *a], check=True, capture_output=True)
    main.mkdir()
    git("init", "-q", "-b", "main")
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init")
    git("worktree", "add", "-q", str(tmp_path / "wt"), "-b", "w")
    python = main / ".venv" / "bin" / "python"
    python.parent.mkdir(parents=True)
    python.write_text(f"#!/bin/sh\necho \"$0 $*\" > {tmp_path / 'ran'}\n")
    python.chmod(0o755)
    # A worker's worktree has an empty .venv (mise creates it), where coordinator.hook was not found (bus-repair p3, item 12).
    (tmp_path / "wt" / ".venv" / "bin").mkdir(parents=True)
    run = subprocess.run([str(REPO / ".claude" / "hooks" / "hook")], input="{}", text=True, capture_output=True,
                         env={"CLAUDE_PROJECT_DIR": str(tmp_path / "wt"), "PATH": "/usr/bin:/bin"})
    assert run.returncode == 0 and (tmp_path / "ran").read_text().split() == [str(python), "-m", "coordinator.hook"]
