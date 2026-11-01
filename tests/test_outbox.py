import json

import pytest

from coordinator import agents, bus, herdr, identity, jobs, outbox
from test_screen import DONE, EXPLAINED

PANE = "w1:p9"


@pytest.fixture
def pane(monkeypatch):
    state = {"screen": DONE, "status": "idle", "typed": [], "sessions": {PANE: "s-1", "w2:p1": "s-2"}}
    monkeypatch.setattr(herdr, "agents", lambda: [{"pane_id": p, "agent_session": {"value": s}} for p, s in state["sessions"].items()])
    monkeypatch.setattr(agents, "status", lambda p: "blocked" if state["screen"] is EXPLAINED else state["status"])
    monkeypatch.setattr(herdr, "visible", lambda p: state["screen"])
    monkeypatch.setattr(herdr, "prompt", lambda p, text: state["typed"].append((p, text)))
    return state


def test_a_queued_exit_waits_for_the_turn_to_end_then_is_typed_once(pane):
    outbox.queue(PANE, "/exit")
    pane["status"] = "working"
    assert outbox.step() == {} and pane["typed"] == []
    pane["status"] = "idle"
    assert outbox.step() == {PANE: ["/exit"]}
    assert outbox.step() == {} and pane["typed"] == [(PANE, "/exit")] and outbox.pending() == {}


def test_a_dialog_holds_everything_queued_for_its_pane_in_order(pane):
    pane["screen"] = EXPLAINED
    outbox.queue(PANE, "/model opus")
    outbox.queue(PANE, "/exit")
    assert outbox.step() == {} and pane["typed"] == []
    pane["screen"] = DONE
    assert outbox.step() == {PANE: ["/model opus", "/exit"]}
    assert [t for _, t in pane["typed"]] == ["/model opus", "/exit"]


def test_the_screen_is_checked_even_when_herdr_does_not_say_blocked(pane, monkeypatch):
    monkeypatch.setattr(agents, "status", lambda p: "working")
    pane["screen"] = EXPLAINED
    outbox.queue(PANE, "/model opus")
    assert outbox.step() == {} and pane["typed"] == []


def test_typing_herdr_refused_goes_back_at_the_front_and_other_panes_still_get_theirs(pane, monkeypatch):
    def prompt(p, text):
        if p == PANE:
            raise herdr.HerdrError("pane gone")
        pane["typed"].append((p, text))

    monkeypatch.setattr(herdr, "prompt", prompt)
    outbox.queue(PANE, "/exit")
    outbox.queue(PANE, "/model opus")
    outbox.queue("w2:p1", "/model opus")
    assert outbox.step() == {"w2:p1": ["/model opus"]}
    assert [e["text"] for e in outbox.pending()[PANE]] == ["/exit", "/model opus"]


def test_an_entry_taken_already_is_never_typed_again(pane):
    entry = outbox.queue(PANE, "/exit")
    assert bus.call("outbox.take", pane=PANE, id=entry["id"])["text"] == "/exit"
    assert bus.call("outbox.take", pane=PANE, id=entry["id"]) is None
    assert outbox._deliver(PANE, [entry], {"pane_id": PANE}) == [] and pane["typed"] == []


def test_only_the_system_the_overwatcher_or_the_panes_own_agent_queues(monkeypatch):
    planner = identity.launch("planner-reaper", "planner", "plan:reaper", "overwatch", pane=PANE)
    other = identity.launch("conv-api", "repo", "conv", "overwatch", pane="w2:p1")
    ow = identity.launch("overwatch", "overwatch", "", None)
    monkeypatch.setenv("COORD_AGENT_TOKEN", planner["token"])
    assert outbox.queue(PANE, "/exit")["text"] == "/exit"
    with pytest.raises(bus.Refused, match="only the web server"):
        bus.call("outbox.take", pane=PANE, id=1)
    monkeypatch.setenv("COORD_AGENT_TOKEN", other["token"])
    with pytest.raises(bus.Refused, match="may not queue"):
        outbox.queue(PANE, "/exit")
    monkeypatch.setenv("COORD_AGENT_TOKEN", ow["token"])
    assert outbox.queue("w2:p1", "/model opus")["id"] == 2


def test_the_old_file_moves_onto_the_bus_once_for_the_session_now_in_each_pane(pane, monkeypatch, tmp_path):
    legacy = tmp_path / "outbox.json"
    monkeypatch.setattr(outbox, "LEGACY", legacy)
    # As live: /exit for a pane whose Session is still there, one for a pane with no agent, and an empty entry.
    old = {PANE: [{"at": "2026-10-31T10:00:00", "text": "/exit"}], "w2F:p1": [{"at": "2026-10-31T19:05:01", "text": "/exit"}],
           "w2:p1": [{"at": "2026-10-31T21:36:27", "text": ""}]}
    legacy.write_text(json.dumps(old))
    live = {a["pane_id"]: a for a in herdr.agents()}
    assert outbox.migrate(live) == 1 and not legacy.exists()
    assert (bus.DIR / "legacy" / "outbox.json").exists()
    # Run again with the same file back (a crash before the move): nothing is added twice.
    legacy.write_text(json.dumps(old))
    assert outbox.migrate(live) == 0 and outbox.migrate(live) == 0
    assert outbox.pending() == {PANE: [{"id": 1, "at": "2026-10-31T10:00:00", "text": "/exit", "session": "s-1"}]}


def test_an_entry_whose_session_left_its_pane_is_dropped_never_typed_to_the_next(pane):
    bus.write(["herdr"], {"agents": [{"pane_id": PANE, "agent_session": {"value": "s-1"}}]})
    assert outbox.queue(PANE, "/exit")["session"] == "s-1"
    outbox.queue("w2:p1", "/exit")
    pane["sessions"] = {PANE: "s-new"}
    assert outbox.step() == {} and pane["typed"] == [] and outbox.pending() == {}
    assert [(d["pane"], d["why"]) for d in bus.read(["outbox_dropped"])] == [(PANE, "its Session left the pane"), ("w2:p1", "no agent in its pane")]


def test_an_empty_outbox_asks_herdr_nothing(monkeypatch):
    monkeypatch.setattr(herdr, "agents", lambda: pytest.fail("asked Herdr"))
    assert outbox.step() == {}


def test_the_outbox_is_a_registered_server_job_run_bounded(pane):
    assert "outbox" in [job.name for job in jobs.registry()]
    outbox.queue(PANE, "/exit")
    job = next(j for j in jobs.registry() if j.name == "outbox")
    for thread in jobs.start([jobs.Job(job.name, 0.01, job.step)], rounds=2):
        thread.join(2)
    assert pane["typed"] == [(PANE, "/exit")] and jobs.runs()["outbox"]["ok"] is True
