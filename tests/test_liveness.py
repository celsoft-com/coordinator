import time

from conftest import inbox, register
from coordinator import bus, liveness


def team(status="working"):
    register(("coord-conv", "coordinator", "conv", "overwatch", "w1:p1"), ("conv-api", "repo", "conv", "coord-conv", "w2:p1"))
    bus.write(["herdr"], {"at": time.time(), "agents": [{"pane_id": "w2:p1", "agent_status": status}, {"pane_id": "w1:p1", "agent_status": "idle"}]})


def test_an_agent_silent_past_its_limit_is_flagged_though_herdr_says_it_is_working():
    team()
    now = time.time()
    assert liveness.step(now + 60) == []
    assert liveness.step(now + liveness.DEFAULT_LIMIT + 5) == ["conv-api"]
    failure = bus.call("failures")[0]
    assert failure["kind"] == "silent" and failure["to"] == "coord-conv" and "while Herdr shows it working" in failure["text"]
    assert bus.call("agent.get", id="conv-api")["silent"] and liveness.step(now + 3 * liveness.DEFAULT_LIMIT) == []
    assert inbox("coord-conv")[-1].startswith(failure["id"])


def test_a_sign_of_life_clears_the_flag_and_starts_the_clock_again():
    team()
    now = time.time()
    liveness.step(now + liveness.DEFAULT_LIMIT + 5)
    bus.call("agent.seen", session="s-conv-api")
    assert "silent" not in bus.call("agent.get", id="conv-api")
    assert liveness.step(time.time() + 60) == []


def test_any_bus_call_from_the_agent_is_a_sign_of_life(monkeypatch):
    team()
    agent = bus.call("agent.get", id="conv-api")
    bus.get().call("identify", auth=(None, "s-conv-api"))
    bus.write(["touch"], 1)
    assert bus.call("agent.get", id="conv-api")["seen"] >= agent["lifecycle_at"]


def test_silence_while_herdr_shows_it_waiting_is_expected():
    team(status="idle")
    assert liveness.step(time.time() + 10 * liveness.DEFAULT_LIMIT) == []


def test_the_architect_gets_the_long_limit_of_a_session_sean_talks_to():
    # f8 and f10: the Architect fell to the five-minute default during long design turns.
    register(("architect", "architect", "architect:", "overwatch", "w9:p1"))
    bus.write(["herdr"], {"at": time.time(), "agents": [{"pane_id": "w9:p1", "agent_status": "working"}]})
    now = time.time()
    assert liveness.LIMITS["architect"] == liveness.LIMITS["planner"]
    assert liveness.step(now + liveness.DEFAULT_LIMIT + 5) == []
    assert liveness.step(now + liveness.LIMITS["architect"] + 5) == ["architect"]

