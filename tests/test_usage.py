import argparse
import time
from pathlib import Path

import pytest

from conftest import inbox, register
from coordinator import agents, bus, cli, herdr, liveness, screen, usage, wake

SCREENS = Path(__file__).parent / "screens"
# Built from the lines the Overwatcher read off every frozen pane on 2026-11-01, 09:12 to 09:50 UTC, in Claude's layout.
LIMITED = (SCREENS / "usage_limit.txt").read_text()


@pytest.fixture
def panes(monkeypatch):
    state = {"screens": {}, "typed": []}
    monkeypatch.setattr(usage, "_checked", {})
    monkeypatch.setattr(herdr, "visible", lambda pane: state["screens"].get(pane, "❯ "))
    monkeypatch.setattr(agents, "status", lambda pane: "idle")
    monkeypatch.setattr(agents, "at_prompt", lambda pane: True)
    monkeypatch.setattr(herdr, "prompt", lambda pane, text: state["typed"].append((pane, text)))
    register(("coord-conv", "coordinator", "conv", "overwatch", "w1:p1"), ("conv-api", "repo", "conv", "coord-conv", "w2:p1"))
    bus.write(["herdr"], {"at": time.time(), "agents": [{"pane_id": "w2:p1", "agent_status": "working"}, {"pane_id": "w1:p1", "agent_status": "idle"}]})
    return state


def test_the_usage_limit_screen_is_read_with_its_reset_time():
    assert screen.usage_limit(LIMITED) == {"limit": "5-hour", "resets": "1:50am (America/Los_Angeles)"}
    assert screen.usage_limit("❯ \n  Usage limit reached · continuing automatically at 1:50am\n") == {"limit": "usage", "resets": "1:50am"}
    assert all(screen.usage_limit(p.read_text()) is None for p in SCREENS.glob("*.txt") if p != SCREENS / "usage_limit.txt")


def test_a_limit_scrolled_up_past_the_bottom_of_the_screen_is_not_current():
    back_at_work = LIMITED.split("────")[0] + "".join(f"⏺ Step {i} done.\n" for i in range(20)) + "❯ \n"
    assert screen.usage_limit(back_at_work) is None


def test_a_frozen_agent_is_held_with_one_failure_and_released_when_back_at_work(panes):
    panes["screens"]["w2:p1"] = LIMITED
    bus.call("send", to="conv-api", text="rebase onto main")
    now = time.time()
    assert usage.step(now) == {"conv-api": "held"}
    held = bus.call("failures")
    assert [(f["kind"], f["agent"], f["to"]) for f in held] == [("usage-limit", "conv-api", "coord-conv")]
    assert "resets 1:50am (America/Los_Angeles)" in held[0]["text"] and inbox("coord-conv")[-1].startswith(held[0]["id"])

    # Held: no Wake-Up typed, none missed, no silence flagged, and nothing new however long it lasts.
    for later in (60, 600, 2400):
        assert usage.step(now + later) == {}
        assert wake.step(now + later) == {"woken": [], "waiting": [], "missed": []}
        assert liveness.step(now + later) == []
    assert panes["typed"] == [] and [f["id"] for f in bus.call("failures")] == [held[0]["id"]]

    panes["screens"]["w2:p1"] = "⏺ Back at it.\n❯ "
    assert usage.step(now + 2500) == {"conv-api": "released"}
    closed = bus.call("failures", open_only=False)[0]
    assert not closed["open"] and closed["by"] == "bus" and "back at work" in closed["note"]
    assert wake.step(now + 2500)["woken"] == ["conv-api"]
    assert liveness.step(time.time() + 60) == []


def test_a_wake_up_typed_before_the_limit_was_seen_is_never_missed(panes):
    bus.call("send", to="conv-api", text="x")
    now = time.time()
    assert wake.step(now)["woken"] == ["conv-api"]
    panes["screens"]["w2:p1"] = LIMITED
    usage.step(now + 1)
    assert wake.step(now + wake.ACK_SECONDS + 5)["missed"] == []
    assert [f["kind"] for f in bus.call("failures")] == ["usage-limit"]


def test_missed_wake_ups_for_one_agent_collapse_into_one_failure_with_a_count(panes):
    now = time.time()
    for n in range(3):
        bus.call("send", to="conv-api", text=f"m{n}")
        typed_at = now + n * (wake.ACK_SECONDS + wake.RETRY_SECONDS + 10)
        assert "conv-api" in wake.step(typed_at)["woken"]
        last = bus.read(["wakes", "conv-api"])["id"]
        bus.call("inbox", id="coord-conv")
        assert wake.step(typed_at + wake.ACK_SECONDS + 5)["missed"] == ["conv-api"]
    [failure] = bus.call("failures")
    assert failure["kind"] == "missed-wake" and failure["count"] == 3 and failure["wake"] == last
    assert "repeated: 3 times" in failure["text"]
    assert sum(t.startswith(failure["id"]) for t in inbox("coord-conv")) == 1


def test_failures_close_in_bulk_by_range_or_by_agent_and_kind():
    tokens = register(("overwatch", "overwatch", "", None), ("coord-conv", "coordinator", "conv", "overwatch", "w1:p1"),
                      ("conv-api", "repo", "conv", "coord-conv", "w2:p1"), ("conv-web", "repo", "conv", "coord-conv", "w3:p1"))
    ids = [bus.call("failure.raise", agent=a, kind=k, text="x")["id"] for a, k in
           (("conv-api", "missed-wake"), ("conv-api", "silent"), ("conv-web", "missed-wake"), ("coord-conv", "silent"))]
    with pytest.raises(bus.Refused, match="closed none"):
        bus.call("failure.close", ids=[f"{ids[3]}"], note="x", auth=(tokens["coord-conv"], None))
    done = bus.call("failure.close", ids=[f"{ids[0]}-{ids[3]}"], note="the usage limit", auth=(tokens["coord-conv"], None))
    assert done["closed"] == ids[:3] and done["refused"] == {ids[3]: f"{ids[3]} is overwatch's to act on"}
    assert [f["id"] for f in bus.call("failures")] == [ids[3]]

    again = [bus.call("failure.raise", agent=a, kind="missed-wake", text="y")["id"] for a in ("conv-api", "conv-web")]
    done = bus.call("failure.close", agent="conv-api", kind="missed-wake", note="usage limit", auth=(tokens["overwatch"], None))
    assert done == {"closed": [again[0]], "refused": {}}
    with pytest.raises(bus.Refused, match="not a Failure id"):
        bus.call("failure.close", ids=["f1-x"], note="x")


def test_the_cli_closes_a_range_or_an_agents_failures(monkeypatch):
    calls = []
    monkeypatch.setattr(bus, "call", lambda op, **kw: calls.append((op, kw)) or {})
    monkeypatch.setattr(cli, "out", lambda data: None)
    for argv in (["failure-close", "f12-f66", "usage", "limit"], ["failure-close", "--agent", "overwatch", "--kind", "silent", "usage", "limit"],
                 ["failure-close", "f3", "done"]):
        args = cli.parser().parse_args(argv)
        args.fn(args)
    assert calls == [("failure.close", {"ids": ["f12-f66"], "note": "usage limit"}),
                     ("failure.close", {"note": "usage limit", "agent": "overwatch", "kind": "silent"}),
                     ("failure.close", {"id": "f3", "note": "done"})]
