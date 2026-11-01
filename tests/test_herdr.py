"""The Herdr layer against a fake Herdr on a real Unix socket: requests go out as Herdr's API names them, answers and events come back typed."""

import json
import shutil
import socket
import tempfile
import threading
from pathlib import Path

import pytest

from coordinator.herdr import AgentState, Event, EventKind, Herdr, HerdrApi, HerdrError, Pane, Subscription, Transport, WorktreeBusy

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
            try:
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
            except OSError:
                pass  # the client hung up, as a subscriber does once it has what it waited for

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


def test_an_agent_runs_in_a_new_worktree_made_from_the_repos_own_workspace(fake):
    f = fake(answers={"worktree.list": {"source": {"repo_root": "/r", "source_workspace_id": "w1"}, "worktrees": [
                          {"path": "/r", "branch": "main", "is_linked_worktree": False, "open_workspace_id": "w1"}]},
                      "worktree.create": {"workspace": {"workspace_id": "w9"}, "tab": {"tab_id": "w9:t1"}},
                      "tab.create": {"root_pane": {"pane_id": "w9:p5"}},
                      "pane.list": {"panes": [{"pane_id": "w9:p1", "tab_id": "w9:t1"}, {"pane_id": "w9:p5", "tab_id": "w9:t2"}]},
                      "pane.process_info": {"process_info": {"shell_pid": 10, "foreground_process_group_id": 10}}})
    pane = herdr_for(f).launch_in_worktree("/r", "acme/api", "web/login", "/dev/worktrees/web/login/acme/api", ["claude", "it's a task"])
    assert pane == "w9:p5"
    assert f.requests == [("worktree.list", {"cwd": "/r"}), ("worktree.list", {"workspace_id": "w1"}),
                          ("worktree.create", {"workspace_id": "w1", "branch": "web/login", "path": "/dev/worktrees/web/login/acme/api",
                                               "label": "web/login", "focus": False}),
                          ("tab.create", {"workspace_id": "w9", "cwd": "/dev/worktrees/web/login/acme/api", "label": "web/login", "focus": False}),
                          ("pane.send_input", {"pane_id": "w9:p5", "keys": ["Enter"],
                                               "text": "cd /dev/worktrees/web/login/acme/api && claude 'it'\"'\"'s a task'"}),
                          ("pane.list", {}), ("pane.process_info", {"pane_id": "w9:p1"}), ("tab.close", {"tab_id": "w9:t1"})]


def test_the_repo_gets_a_workspace_with_no_agent_when_none_is_open(fake):
    f = fake(answers={"worktree.list": {"source": {"repo_root": "/r", "source_workspace_id": None}, "worktrees": []},
                      "workspace.create": {"workspace": {"workspace_id": "w5"}}})
    assert herdr_for(f).repo_workspace("/r", "acme/api") == "w5"
    assert f.requests[1] == ("workspace.create", {"cwd": "/r", "label": "acme/api", "focus": False})


def test_a_branch_with_a_worktree_is_reused_when_no_claude_runs_there(fake):
    f = fake(answers={"pane.list": {"panes": [PANES[1]]}, "worktree.list": {"source": {"repo_root": "/r", "source_workspace_id": "w1"}, "worktrees": [
                          {"path": "/old/place", "branch": "web/login", "is_linked_worktree": True, "open_workspace_id": None}]},
                      "worktree.open": {"workspace": {"workspace_id": "w8"}}, "tab.create": {"root_pane": {"pane_id": "w8:p3"}}})
    assert herdr_for(f).launch_in_worktree("/r", "acme/api", "web/login", "/new/place", ["claude"]) == "w8:p3"
    assert ("worktree.open", {"workspace_id": "w1", "path": "/old/place", "label": "web/login", "focus": False}) in f.requests
    assert f.requests[-1][1]["text"] == "cd /old/place && claude"


def test_a_worktree_already_open_gets_a_new_tab_in_its_workspace(fake):
    f = fake(answers={"pane.list": {"panes": []}, "worktree.list": {"source": {"repo_root": "/r", "source_workspace_id": "w1"}, "worktrees": [
                          {"path": "/old/place", "branch": "web/login", "is_linked_worktree": True, "open_workspace_id": "w7"}]},
                      "tab.create": {"root_pane": {"pane_id": "w7:p4"}}})
    assert herdr_for(f).launch_in_worktree("/r", "acme/api", "web/login", "/new/place", ["claude"]) == "w7:p4"
    assert ("tab.create", {"workspace_id": "w7", "cwd": "/old/place", "label": "web/login", "focus": False}) in f.requests


def test_wake_is_false_when_herdr_refuses_and_herdrs_message_is_kept(fake):
    f = fake(answers={"agent.prompt": {"error": {"code": "agent_blocked", "message": "agent is blocked"}}})
    assert herdr_for(f).wake("w1:p1", "BUS: 1 new") is False
    assert f.requests == [("agent.prompt", {"target": "w1:p1", "text": "BUS: 1 new"})]
    with pytest.raises(HerdrError, match="agent.prompt: agent is blocked"):
        HerdrApi(Transport(f.path)).prompt_agent("w1:p1", "x")


def test_end_exits_claude_then_closes_the_pane(fake):
    f = fake(answers={"pane.list": {"panes": [PANES[0]]}})
    herdr_for(f).end("w1:p1", seconds=1)
    sent = [m for m, _ in f.requests if m != "pane.list"]
    assert sent == ["pane.send_keys", "pane.send_input", "pane.close"]
    assert next(b for m, b in f.requests if m == "pane.send_input") == {"pane_id": "w1:p1", "text": "/exit", "keys": ["Enter"]}


def test_end_can_leave_the_pane_open_and_skips_exit_where_no_claude_runs(fake):
    f = fake(answers={"pane.list": {"panes": [PANES[1]]}})
    herdr_for(f).end("w1:p2", seconds=1, close=False)
    assert [m for m, _ in f.requests if m != "pane.list"] == []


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


def test_a_worktree_another_session_is_working_in_is_refused(fake, tmp_path):
    worktree = tmp_path / "wt"
    (worktree / "src").mkdir(parents=True)
    other = {**PANES[0], "cwd": str(worktree / "src"), "agent_session": {"value": "someone-else"}}
    f = fake(answers={"pane.list": {"panes": [other]}, "worktree.list": {"source": {"repo_root": "/r", "source_workspace_id": "w1"}, "worktrees": [
                          {"path": str(worktree), "branch": "web/login", "is_linked_worktree": True, "open_workspace_id": "w7"}]}})
    with pytest.raises(WorktreeBusy, match="someone-else") as caught:
        herdr_for(f).launch_in_worktree("/r", "acme/api", "web/login", "/new/place", ["claude"])
    assert caught.value.sessions == ["someone-else"]
    assert not any(m in ("tab.create", "pane.send_input") for m, _ in f.requests)


def test_a_worktree_with_only_our_own_session_in_it_is_taken_back(fake, tmp_path):
    worktree = tmp_path / "wt"
    worktree.mkdir()
    ours = {**PANES[0], "cwd": str(worktree), "agent_session": {"value": "mine"}}
    f = fake(answers={"pane.list": {"panes": [ours]}, "worktree.list": {"source": {"repo_root": "/r", "source_workspace_id": "w1"}, "worktrees": [
                          {"path": str(worktree), "branch": "k", "is_linked_worktree": True, "open_workspace_id": "w7"}]},
                      "tab.create": {"root_pane": {"pane_id": "w7:p9"}}})
    assert herdr_for(f).launch_in_worktree("/r", "acme/api", "k", "/x", ["claude"], ours=frozenset({"mine"})) == "w7:p9"
    assert herdr_for(f).running("mine").id == "w1:p1" and herdr_for(f).running("nobody") is None


def test_an_event_stream_keeps_reading_after_a_quiet_second(fake):
    import threading, time
    f = fake(events=[])
    got, done = [], threading.Event()

    def listen():
        for event in HerdrApi(Transport(f.path)).subscribe([Subscription(EventKind.PANE_CLOSED)], stop=done.is_set):
            got.append(event)
    t = threading.Thread(target=listen)
    t.start()
    time.sleep(2.5)
    done.set()
    t.join(5)
    assert not t.is_alive()


@pytest.mark.parametrize("panes, info", [
    ([{"pane_id": "a", "tab_id": "t"}, {"pane_id": "b", "tab_id": "t"}], {"shell_pid": 1, "foreground_process_group_id": 1}),
    ([{"pane_id": "a", "tab_id": "t"}], {"shell_pid": 1, "foreground_process_group_id": 7}),
    ([{"pane_id": "a", "tab_id": "t", "agent": "claude", "agent_session": {"value": "s"}}], {"shell_pid": 1, "foreground_process_group_id": 1}),
])
def test_a_default_tab_split_by_a_layout_or_running_something_is_kept(fake, panes, info):
    f = fake(answers={"pane.list": {"panes": panes}, "pane.process_info": {"process_info": info}})
    assert herdr_for(f).close_if_bare("t") is False
    assert not any(m == "tab.close" for m, _ in f.requests)
