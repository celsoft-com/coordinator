import time

import pytest

from coordinator import agents, bus, herdr, identity, wake


@pytest.fixture
def panes(monkeypatch):
    state = {"status": {}, "typed": []}
    monkeypatch.setattr(agents, "status", lambda pane: state["status"].get(pane, "idle"))
    monkeypatch.setattr(agents, "at_prompt", lambda pane: state["status"].get(pane, "idle") != "blocked")
    monkeypatch.setattr(herdr, "prompt", lambda pane, text: state["typed"].append((pane, text)))
    for agent_id, role, lead, pane, mcp in (("coord-conv", "coordinator", "overwatch", "w1:p1", False), ("conv-api", "repo", "coord-conv", "w2:p1", True)):
        identity.launch(agent_id, role, "conv", lead, mcp=mcp, pane=pane)
        identity.claim(agent_id, f"s-{agent_id}")
    return state


def test_an_agent_with_unread_messages_is_woken_at_its_prompt_and_reading_acknowledges(panes):
    bus.call("send", to="conv-api", text="rebase onto main")
    now = time.time()
    assert wake.step(now) == {"woken": ["conv-api"], "waiting": [], "missed": []}
    pane, text = panes["typed"][0]
    assert pane == "w2:p1" and text.startswith("BUS w1: 1 new on the bus from system.") and "mcp__bus__inbox" in text
    assert wake.step(now + 1)["woken"] == []
    bus.call("inbox", id="conv-api")
    assert bus.read(["wakes", "conv-api"])["acked"]
    assert wake.step(now + wake.ACK_SECONDS + 5) == {"woken": [], "waiting": [], "missed": []}


def test_a_busy_or_blocked_agent_is_woken_only_once_back_at_its_prompt(panes):
    bus.call("send", to="coord-conv", text="x")
    panes["status"]["w1:p1"] = "working"
    assert wake.step()["waiting"] == ["coord-conv"]
    panes["status"]["w1:p1"] = "blocked"
    assert wake.step()["waiting"] == ["coord-conv"] and panes["typed"] == []
    panes["status"]["w1:p1"] = "done"
    assert wake.step()["woken"] == ["coord-conv"]
    # Every agent is told only the MCP tool, never the CLI, whatever its launch recorded.
    assert "mcp__bus__inbox" in panes["typed"][0][1] and "coord" not in panes["typed"][0][1]


def test_a_wake_up_not_acknowledged_in_seconds_is_raised_to_the_lead_and_tried_again_later(panes):
    bus.call("send", to="conv-api", text="rebase")
    now = time.time()
    wake.step(now)
    assert wake.step(now + wake.ACK_SECONDS - 1)["missed"] == []
    assert wake.step(now + wake.ACK_SECONDS + 1)["missed"] == ["conv-api"]
    failure = bus.call("failures")[0]
    assert failure["agent"] == "conv-api" and failure["kind"] == "missed-wake" and failure["to"] == "coord-conv" and failure["open"]
    told = bus.call("inbox", id="coord-conv")
    assert told[0]["type"] == "failure" and "did not acknowledge wake-up w1" in told[0]["text"]
    assert wake.step(time.time() + wake.ACK_SECONDS + 2)["woken"] == []
    assert wake.step(time.time() + wake.RETRY_SECONDS + 5)["woken"] == ["conv-api"] and panes["typed"][-1][1].startswith("BUS w2:")
    assert bus.read(["wakes", "conv-api"])["tries"] == 2


def test_agents_out_of_their_lifecycle_are_never_woken(panes):
    bus.call("send", to="conv-api", text="x")
    bus.call("agent.state", id="conv-api", to="retired")
    assert wake.step()["woken"] == [] and panes["typed"] == []


def test_a_released_worker_still_running_is_woken_for_its_leads_message(panes):
    bus.call("agent.state", id="conv-api", to="released")
    bus.get().call("send", auth=(None, "s-coord-conv"), to="conv-api", text="review notes")
    assert wake.step()["woken"] == ["conv-api"]


def test_a_wake_up_pending_when_its_agent_leaves_its_lifecycle_is_never_raised_as_missed(panes):
    bus.call("publish", type="files", files=["harness/skills/herdr/SKILL.md"], commits=["abc landed"])
    bus.call("send", to="conv-api", text="x")
    now = time.time()
    assert wake.step(now)["woken"] == ["coord-conv", "conv-api"]
    bus.call("agent.state", id="conv-api", to="retired", why="its work landed")
    bus.call("agent.state", id="coord-conv", to="stopping")
    bus.call("agent.state", id="coord-conv", to="stopped")
    assert wake.step(now + wake.ACK_SECONDS + 5)["missed"] == [] and bus.call("failures") == []
    assert bus.read(["wakes"], {}) == {}
    # Retired, its routed files change is dropped; another agent's message stays unread. Stopped, it keeps both.
    box = {m["type"]: m for m in bus.read(["inbox", "conv-api"])}
    assert box["files"]["dropped"] == "retired" and not box["message"].get("read")
    assert not any(m.get("read") for m in bus.read(["inbox", "coord-conv"]))


def test_a_stopped_agent_started_again_is_not_found_overdue_on_its_old_wake_up(panes):
    bus.call("send", to="conv-api", text="x")
    now = time.time()
    wake.step(now)
    bus.call("agent.state", id="conv-api", to="exited")
    bus.call("agent.state", id="conv-api", to="running")
    assert wake.step(now + wake.ACK_SECONDS + 5) == {"woken": ["conv-api"], "waiting": [], "missed": []}


def test_a_wake_up_left_unacknowledged_by_a_server_restart_is_typed_again_never_raised_as_missed(panes):
    # The Architect's inbox call on a Wake-Up got ECONNREFUSED while `web stop` and `web start` restarted the server.
    bus.call("send", to="conv-api", text="rebase")
    now = time.time()
    wake.step(now)
    assert bus.call("wake.restarted") == {"dropped": ["conv-api"]}
    assert wake.step(now + wake.ACK_SECONDS + 1) == {"woken": ["conv-api"], "waiting": [], "missed": []}
    assert panes["typed"][-1][1].startswith("BUS w2:") and bus.call("failures") == []
    bus.call("inbox", id="conv-api")
    assert bus.read(["wakes", "conv-api"])["acked"]
    # An acknowledged or already missed wake-up is history, not dropped again.
    assert bus.call("wake.restarted") == {"dropped": []}


def test_the_bus_server_drops_unacknowledged_wake_ups_as_it_starts(monkeypatch):
    from coordinator import busserver, jobs
    calls = []
    monkeypatch.setattr(bus, "become_server", lambda: None)
    monkeypatch.setattr(bus, "publish", lambda port: None)
    monkeypatch.setattr(bus, "call", lambda op, **kw: calls.append(op))
    monkeypatch.setattr(wake, "loop", lambda: None)
    monkeypatch.setattr(jobs, "start", lambda: None)
    server = busserver.start(0)
    server.shutdown()
    server.server_close()
    assert calls == ["wake.restarted", "run.restarted", "landing.unfinished"]


def test_an_urgent_message_wakes_a_working_agent_at_once_but_never_into_a_dialog(panes):
    panes["status"]["w2:p1"] = "working"
    bus.call("send", to="conv-api", text="normal note")
    assert wake.step()["waiting"] == ["conv-api"] and panes["typed"] == []
    bus.get().call("send", auth=(None, "s-coord-conv"), to="conv-api", text="stop: wrong file", urgent=True)
    panes["status"]["w2:p1"] = "blocked"
    assert wake.step()["waiting"] == ["conv-api"] and panes["typed"] == []
    panes["status"]["w2:p1"] = "working"
    now = time.time()
    assert wake.step(now)["woken"] == ["conv-api"]
    pane, text = panes["typed"][0]
    assert pane == "w2:p1" and text.startswith("BUS w1: URGENT from coord-conv: stop and read it before anything else. 2 new")
    # Typed into a working agent, it waits in Claude's input, so it has URGENT_ACK_SECONDS to be read, not ACK_SECONDS.
    assert bus.read(["wakes", "conv-api"])["busy"]
    assert wake.step(now + wake.ACK_SECONDS + 5)["missed"] == []
    assert wake.step(now + wake.URGENT_ACK_SECONDS + 5)["missed"] == ["conv-api"]
    assert "did not acknowledge urgent wake-up w1 within 300 seconds" in bus.call("failures")[0]["text"]


def test_an_urgent_message_skips_the_retry_wait_after_a_missed_wake_up(panes):
    bus.call("send", to="conv-api", text="x")
    now = time.time()
    wake.step(now)
    assert wake.step(now + wake.ACK_SECONDS + 1)["missed"] == ["conv-api"]
    assert "conv-api" not in wake.step(now + wake.ACK_SECONDS + 2)["woken"]
    bus.get().call("send", auth=(None, "s-coord-conv"), to="conv-api", text="now", urgent=True)
    assert "conv-api" in wake.step(now + wake.ACK_SECONDS + 3)["woken"]


def test_only_a_lead_its_lead_the_overwatcher_or_sean_sends_urgent(panes):
    identity.launch("overwatch", "overwatch", "", None)
    identity.claim("overwatch", "s-ow")
    with pytest.raises(bus.Refused, match="only coord-conv's lead"):
        bus.get().call("send", auth=(None, "s-conv-api"), to="coord-conv", text="x", urgent=True)
    assert bus.get().call("send", auth=(None, "s-coord-conv"), to="conv-api", text="x", urgent=True)["urgent"]
    assert bus.get().call("send", auth=(None, "s-ow"), to="coord-conv", text="x", urgent=True)["urgent"]
    # Sean: his Web Page, or his terminal, which carries no identity.
    assert bus.call("send", to="conv-api", text="x", urgent=True, sean=True)["urgent"]
    assert bus.call("send", to="conv-api", text="x", urgent=True)["urgent"]
    assert "urgent" not in bus.call("send", to="conv-api", text="x")
