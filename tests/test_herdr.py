"""The Herdr layer against a fake Herdr on a real Unix socket: requests go out as Herdr's API names them, answers and events come back typed."""

import json
import shutil
import socket
import tempfile
import threading
from pathlib import Path

import pytest

from coordinator.herdr import AgentState, Event, EventKind, Herdr, HerdrApi, HerdrError, Pane, Subscription, Transport

PANES = [{"pane_id": "w1:p1", "workspace_id": "w1", "cwd": "/r", "agent": "claude", "agent_status": "working",
          "agent_session": {"value": "sess-1"}, "terminal_title_stripped": "fixing tests"},
         {"pane_id": "w1:p2", "workspace_id": "w1", "cwd": "/r", "agent": None}]


class FakeHerdr:
    """Answers each request from a table, records it, and streams events to subscribers."""

    def __init__(self, path, answers=None, events=()):
        self.path, self.answers, self.events, self.requests = path, answers or {}, list(events), []
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.bind(str(path))
        self.sock.listen()
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            with conn, conn.makefile("rwb") as f:
                request = json.loads(f.readline())
                self.requests.append((request["method"], request["params"]))
                if request["method"] == "events.subscribe":
                    f.write(json.dumps({"id": "stream", "result": {"type": "subscription_started"}}).encode() + b"\n")
                    for event in self.events:
                        f.write(json.dumps(event).encode() + b"\n")
                    f.flush()
                    continue
                answer = self.answers.get(request["method"], {})
                reply = {"id": request["id"], "error": answer["error"]} if "error" in answer else {"id": request["id"], "result": answer}
                f.write(json.dumps(reply).encode() + b"\n")

    def close(self):
        self.sock.close()


@pytest.fixture
def fake():
    # macOS caps a socket path near 100 characters, longer than pytest's temp folders, so the fake gets a short one.
    folder = Path(tempfile.mkdtemp(prefix="h", dir="/tmp"))
    made = []

    def make(**kw):
        made.append(FakeHerdr(folder / f"{len(made)}.sock", **kw))
        return made[-1]
    yield make
    for f in made:
        f.close()
    shutil.rmtree(folder)


def herdr_for(f):
    return Herdr(HerdrApi(Transport(f.path)))


def test_panes_come_back_typed(fake):
    f = fake(answers={"pane.list": {"type": "pane_list", "panes": PANES}})
    panes = herdr_for(f).panes()
    assert panes == [Pane("w1:p1", "w1", "/r", "fixing tests", "sess-1", AgentState.WORKING), Pane("w1:p2", "w1", "/r")]


def test_launch_opens_an_unfocused_tab_and_runs_the_command_quoted(fake):
    f = fake(answers={"tab.create": {"root_pane": {"pane_id": "w1:p9"}}})
    pane = herdr_for(f).launch("w1", "/my repo", "free-1", ["claude", "--name", "free-1", "it's a task"])
    assert pane == "w1:p9"
    assert f.requests[0] == ("tab.create", {"workspace_id": "w1", "cwd": "/my repo", "label": "free-1", "focus": False})
    assert f.requests[1] == ("pane.send_input", {"pane_id": "w1:p9", "keys": ["Enter"],
                                                 "text": "cd '/my repo' && claude --name free-1 'it'\"'\"'s a task'"})


def test_wake_is_false_when_herdr_refuses_and_herdrs_message_is_kept(fake):
    f = fake(answers={"agent.prompt": {"error": {"code": "agent_blocked", "message": "agent is blocked"}}})
    assert herdr_for(f).wake("w1:p1", "BUS: 1 new") is False
    assert f.requests == [("agent.prompt", {"target": "w1:p1", "text": "BUS: 1 new"})]
    with pytest.raises(HerdrError, match="agent.prompt: agent is blocked"):
        HerdrApi(Transport(f.path)).prompt_agent("w1:p1", "x")


def test_end_exits_claude_then_closes_the_pane(fake):
    f = fake(answers={"pane.list": {"panes": [PANES[1]]}})
    herdr_for(f).end("w1:p2", seconds=1)
    assert [m for m, _ in f.requests] == ["pane.send_keys", "pane.send_input", "pane.list", "pane.close"]
    assert f.requests[1][1] == {"pane_id": "w1:p2", "text": "/exit", "keys": ["Enter"]}


def test_events_come_back_typed_and_unknown_kinds_are_skipped(fake):
    f = fake(events=[{"event": "pane_closed", "data": {"type": "pane_closed", "pane_id": "w1:p1", "workspace_id": "w1"}},
                     {"event": "something_new", "data": {}},
                     {"event": "pane_agent_status_changed", "data": {"pane_id": "w1:p2", "agent_status": "idle"}}])
    got = list(HerdrApi(Transport(f.path)).subscribe([Subscription(EventKind.PANE_CLOSED)], stop=lambda: False))
    assert [(e.kind, e.pane) for e in got] == [(EventKind.PANE_CLOSED, "w1:p1"), (EventKind.PANE_AGENT_STATUS_CHANGED, "w1:p2")]
    assert f.requests == [("events.subscribe", {"subscriptions": [{"type": "pane.closed"}]})]


def test_a_per_pane_event_needs_its_pane():
    with pytest.raises(ValueError, match="one pane"):
        Subscription(EventKind.PANE_AGENT_STATUS_CHANGED)
    assert Subscription(EventKind.PANE_AGENT_STATUS_CHANGED, "w1:p1").wire() == {"type": "pane.agent_status_changed", "pane_id": "w1:p1"}


def test_watch_hands_over_every_pane_at_start_and_on_each_change(fake):
    f = fake(answers={"pane.list": {"panes": PANES}}, events=[{"event": "pane_closed", "data": {"pane_id": "w1:p2"}}])
    seen = []
    herdr_for(f).watch(seen.append, stop=lambda: len(seen) >= 2)
    assert len(seen) == 2 and seen[0][0].claude_session == "sess-1"
    subscribed = next(p for m, p in f.requests if m == "events.subscribe")["subscriptions"]
    assert {"type": "pane.closed"} in subscribed and {"type": "pane.agent_status_changed", "pane_id": "w1:p1"} in subscribed


def test_no_herdr_is_an_error_not_a_hang(tmp_path):
    with pytest.raises(HerdrError, match="Herdr's socket"):
        HerdrApi(Transport(tmp_path / "none.sock")).panes()
