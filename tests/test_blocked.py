import time

import pytest

from conftest import inbox, register
from coordinator import blocked, bus, herdr, liveness

QUESTION = """
 ☐ Scope

Which tools come first?

❯ 1. Adopt and retire
  2. Diff for the Overwatcher
  3. Type something.

Enter to select · ↑/↓ to navigate · Esc to cancel
"""


@pytest.fixture
def team(monkeypatch):
    monkeypatch.setattr(blocked, "_checked", {})
    screens = {}
    monkeypatch.setattr(herdr, "visible", lambda pane: screens.get(pane, "> "))
    register(("maintainer", "maintainer", "", "overwatch", "w1:p1"), ("bus-p1", "maintenance", "maintenance:bus", "maintainer", "w2:p1"))
    return screens


def herdr_says(status):
    bus.write(["herdr"], {"at": time.time(), "agents": [{"pane_id": "w2:p1", "agent_status": status}, {"pane_id": "w1:p1", "agent_status": "idle"}]})


def test_a_worker_blocked_on_a_question_tells_its_lead_at_once(team):
    herdr_says("blocked")
    team["w2:p1"] = QUESTION
    now = time.time()
    assert blocked.step(now) == {"dialogs": ["bus-p1"], "undelivered": []}
    told = bus.call("inbox", id="maintainer")[-1]
    assert told["type"] == "dialog" and "bus-p1 is waiting on you in a question Dialog" in told["text"] and "Adopt and retire" in told["text"]
    assert bus.call("failures") == []
    # Told once per Dialog, however often the screen is read.
    assert blocked.step(now + blocked.RECHECK_SECONDS + 1)["dialogs"] == []
    team["w2:p1"] = "> "
    herdr_says("working")
    blocked.step(now + 2 * blocked.RECHECK_SECONDS + 2)
    assert "dialog" not in bus.call("agent.get", id="bus-p1")


def test_a_dialog_herdr_reports_as_working_is_raised_within_a_minute_not_left_silent(team):
    # Failure f4: Herdr said working while the worker sat in a question Dialog, and silence was raised 34 minutes late.
    herdr_says("working")
    team["w2:p1"] = QUESTION
    now = time.time()
    assert blocked.step(now + 10)["dialogs"] == []
    assert blocked.step(now + blocked.DIALOG_QUIET + 1)["dialogs"] == ["bus-p1"]
    (failure,) = bus.call("failures")
    assert failure["kind"] == "hidden-dialog" and failure["to"] == "maintainer" and "while Herdr says it is working" in failure["text"]
    # Waiting on a Dialog is not silence.
    assert liveness.step(now + 10 * liveness.DEFAULT_LIMIT) == []


def test_a_message_held_by_a_dialog_is_raised_to_its_sender(team):
    # The Tasks for bus-repair p1 and p2 sat undelivered for 15 minutes behind a question Dialog with nothing raised.
    herdr_says("blocked")
    team["w2:p1"] = QUESTION
    now = time.time()
    blocked.step(now)
    sent = bus.get().call("send", auth=(None, "s-maintainer"), to="bus-p1", text="Your Task: build p1")
    assert blocked.step(now + 10)["undelivered"] == []
    assert blocked.step(now + blocked.HELD_SECONDS + 5)["undelivered"] == ["bus-p1"]
    (failure,) = bus.call("failures")
    assert failure["kind"] == "undelivered" and failure["to"] == "maintainer" and f"cannot read message {sent['id']}" in failure["text"]
    assert inbox("maintainer")[-1].startswith(failure["id"])
    assert blocked.step(now + 3 * blocked.HELD_SECONDS)["undelivered"] == []


def test_agents_sean_answers_by_remote_control_are_left_to_him(team):
    register(("coord-conv", "coordinator", "conv", "overwatch", "w3:p1"))
    bus.write(["herdr"], {"at": time.time(), "agents": [{"pane_id": "w3:p1", "agent_status": "blocked"}]})
    team["w3:p1"] = QUESTION
    assert blocked.step(time.time()) == {"dialogs": [], "undelivered": []}
