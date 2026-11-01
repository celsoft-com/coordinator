import time

import pytest

from conftest import inbox, register
from coordinator import bus, failures, herdr, identity, setup


def team():
    return register(("overwatch", "overwatch", "", None), ("coord-conv", "coordinator", "conv", "overwatch", "w1:p1"),
                    ("conv-api", "repo", "conv", "coord-conv", "w2:p1"))


def test_an_overdue_reply_goes_to_the_agent_waiting_and_stays_open_until_closed():
    tokens = team()
    sent = bus.call("send", to="conv-api", text="Is the PR up?", expect=60, auth=(tokens["coord-conv"], None))
    assert sent["expects"]
    now = time.time()
    assert failures.step(now + 30) == {"overdue": [], "reminded": []}
    assert failures.step(now + 61)["overdue"] == [sent["id"]]
    failure = bus.call("failures")[0]
    assert (failure["kind"], failure["to"], failure["agent"], failure["effort"]) == ("overdue-reply", "coord-conv", "conv-api", "conv")
    assert inbox("coord-conv")[-1].startswith(f"{failure['id']}: conv-api has not replied")
    assert failures.step(now + 120)["overdue"] == []
    with pytest.raises(bus.Refused, match="coord-conv's to act on"):
        bus.call("failure.close", id=failure["id"], note="x", auth=(tokens["conv-api"], None))
    closed = bus.call("failure.close", id=failure["id"], note="Pinged it; PR is up", auth=(tokens["coord-conv"], None))
    assert not closed["open"] and closed["by"] == "coord-conv" and bus.call("failures") == []


def test_any_message_back_counts_as_the_reply():
    tokens = team()
    bus.call("send", to="conv-api", text="Is the PR up?", expect=60, auth=(tokens["coord-conv"], None))
    bus.call("send", to="lead", text="Yes, #142", auth=(tokens["conv-api"], None))
    assert failures.step(time.time() + 120)["overdue"] == [] and bus.call("failures") == []


def test_an_open_failure_is_repeated_to_its_agent_until_acted_on():
    team()
    failure = bus.call("failure.raise", agent="conv-api", kind="exited", text="conv-api exited")
    now = time.time()
    assert failures.step(now + 60)["reminded"] == []
    assert failures.step(now + failures.REMIND_SECONDS + 1)["reminded"] == [failure["id"]]
    assert inbox("coord-conv")[-1] == f"Still open: {failure['id']}: conv-api exited. Act on it, then close it with what you did."
    bus.call("failure.close", id=failure["id"], note="respawned it")
    assert failures.step(now + 3 * failures.REMIND_SECONDS)["reminded"] == []


def test_an_agent_that_exits_unasked_and_a_session_conflict_are_failures(monkeypatch):
    team()
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: None)
    setup.settle_gone("conv-api")
    identity.claim("conv-api", "s-new")
    identity.claim("conv-api", "s-conv-api")
    kinds = {f["kind"]: f["to"] for f in bus.call("failures")}
    assert kinds == {"exited": "coord-conv", "session-conflict": "coord-conv"}
