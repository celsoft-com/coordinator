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


def test_a_transcript_change_on_any_page_is_a_sign_of_life(monkeypatch, tmp_path):
    # f10: the Architect was editing DESIGN.md while the bus saw no transcript change, since only Effort Rosters were read.
    from coordinator import agents, herdr, llm, status
    from coordinator.effort import Effort
    monkeypatch.setattr(agents, "PROJECTS", tmp_path)
    monkeypatch.setattr(herdr, "agents", lambda: [])
    monkeypatch.setattr(llm, "available", lambda: False)
    register(("architect", "architect", "architect:", "overwatch", "w9:p1"), ("gap6", "maintenance", "maintenance:bus", "maintainer", "w9:p2"))
    cwd = "/repo/coordinator"
    for work, name in ((Effort.architect(), "architect"), (Effort.open_maintenance("bus"), "gap6")):
        work.enlist(name, pane_id=f"w9:p{1 if name == 'architect' else 2}", cwd=cwd, session=f"s-{name}")
        path = agents.transcript(cwd, f"s-{name}")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('{"type": "user", "message": {"content": "go"}}\n')
    before = {i: bus.call("agent.get", id=i).get("seen") for i in ("architect", "gap6")}
    time.sleep(1.1)
    status.refresh_all()
    assert all(bus.call("agent.get", id=i)["seen"] > (before[i] or "") for i in ("architect", "gap6"))
