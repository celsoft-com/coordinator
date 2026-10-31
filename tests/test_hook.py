import io
import json
import time
from pathlib import Path

import pytest

from coordinator import agents, effort as effort_mod, heartbeat, hook
from coordinator.effort import Effort

PAYLOAD = json.loads((Path(__file__).parent / "data" / "post-ask-user-question.json").read_text())


@pytest.fixture
def env(tmp_path, monkeypatch):
    (tmp_path / "archetypes" / "default").mkdir(parents=True)
    (tmp_path / "tmp" / "hooks").mkdir(parents=True)
    monkeypatch.setattr(effort_mod, "EFFORTS", tmp_path / "efforts")
    monkeypatch.setattr(effort_mod, "ARCHETYPES", tmp_path / "archetypes")
    monkeypatch.setattr(hook, "ROOT", tmp_path)
    monkeypatch.setattr(heartbeat, "HEARTBEATS", tmp_path / "tmp" / "heartbeats")
    monkeypatch.setattr(agents, "current_dialog", lambda agent: None)
    effort = Effort.create("conv", "default")
    effort.add_pending(agent="conv-platform", repo="platform", about="login fix", context="Push it?", choices=["Push, open PR", "Wait"], thread=[])
    return tmp_path


def run(monkeypatch, capsys, role, event, slug="conv"):
    if role:
        (hook.ROOT / "tmp" / "hooks" / "s1.role").write_text(role + "\n")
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
    reason = run(monkeypatch, capsys, "overwatch", stop(), slug=None)["reason"]
    assert "`mise run coord -- overwatch`" in reason and "`mise run coord -- web follow`" in reason
    heartbeat.beat("overwatch")
    reason = run(monkeypatch, capsys, "overwatch", stop(), slug=None)["reason"]
    assert "`mise run coord -- overwatch`" not in reason and "`mise run coord -- web follow`" in reason
    heartbeat.beat("web-follow")
    assert run(monkeypatch, capsys, "overwatch", stop(), slug=None) is None


def test_answered_decisions_block_even_after_a_stop_hook_continue(env, monkeypatch, capsys):
    heartbeat.beat("watch-conv")
    context = run(monkeypatch, capsys, "coordinator", PAYLOAD | {"tool_response": {**PAYLOAD["tool_response"], "questions": [{**PAYLOAD["tool_response"]["questions"][0], "question": "q1 push it?"}], "answers": {"q1 push it?": "Push, open PR"}}})
    assert "resolve q1" in context["hookSpecificOutput"]["additionalContext"]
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
