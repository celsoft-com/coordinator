import os
import time

import pytest

from test_install import load_reaper

HOUR = 3600


@pytest.fixture
def reaper(monkeypatch, tmp_path):
    module = load_reaper(monkeypatch)
    monkeypatch.setattr(module, "HOME", str(tmp_path))
    monkeypatch.setattr(module, "STATE_DIR", str(tmp_path / "state"))
    (tmp_path / "state").mkdir()
    module.agents, module.reaped = [], []

    def herdr(*args):
        if args[:2] == ("agent", "list"):
            return {"agents": module.agents}
        if args[:2] == ("agent", "get"):
            return {"agent": next(a for a in module.agents if a["pane_id"] == args[2])}
        raise AssertionError(f"unexpected herdr {args}")

    monkeypatch.setattr(module, "herdr", herdr)
    monkeypatch.setattr(module, "why_kept", lambda agent, session, dirs: None)
    monkeypatch.setattr(module, "reap", lambda agent, session, dry_run: module.reaped.append(session))
    return module


def agent(pane, session, status="idle", seq=1):
    return {"agent": "claude", "pane_id": pane, "agent_status": status, "state_change_seq": seq, "agent_session": {"value": session}}


def transcript(reaper, session, age):
    path = f"{reaper.HOME}/.claude/projects/proj/{session}.jsonl"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, "w").close()
    stamp = time.time() - age
    os.utime(path, (stamp, stamp))


def test_a_new_session_with_no_transcript_yet_is_not_reaped(reaper):
    reaper.agents = [agent("w2J:p1", "fresh")]
    state = reaper.poll({}, {}, False)
    assert reaper.reaped == [] and time.time() - state["w2J:p1 fresh"]["since"] < 5
    assert reaper.poll({}, state, False) == state and reaper.reaped == []


def test_a_new_session_with_a_fresh_transcript_is_not_reaped(reaper):
    reaper.agents = [agent("w3:p1", "young")]
    transcript(reaper, "young", 60)
    reaper.poll({}, {}, False)
    assert reaper.reaped == []


def test_a_session_first_seen_after_a_reaper_restart_keeps_its_idle_time(reaper):
    reaper.agents = [agent("w4:p1", "old")]
    transcript(reaper, "old", 2 * HOUR)
    reaper.poll({}, {}, False)
    assert reaper.reaped == ["old"]


def test_a_seen_session_idle_past_the_limit_is_reaped_and_a_busy_one_is_not(reaper):
    reaper.agents = [agent("w5:p1", "idle"), agent("w6:p1", "busy", status="working")]
    long_ago = time.time() - 2 * HOUR
    state = {"w5:p1 idle": {"seq": 1, "since": long_ago}, "w6:p1 busy": {"seq": 1, "since": long_ago}}
    reaper.poll({}, state, False)
    assert reaper.reaped == ["idle"]


def test_a_state_change_restarts_the_clock(reaper):
    reaper.agents = [agent("w7:p1", "moved", seq=2)]
    reaper.poll({}, {"w7:p1 moved": {"seq": 1, "since": time.time() - 2 * HOUR}}, False)
    assert reaper.reaped == []
