import threading
from datetime import datetime, timezone

import pytest

from conftest import REAL_STATUS
from coordinator import bus, busserver, herdr
from coordinator import server as server_status


@pytest.fixture
def server(monkeypatch):
    """A real bus server in this process; the test's own calls reach it over HTTP as another process's would."""
    holder = bus._bus
    holder.hold()
    srv = busserver.make(0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    remote = bus.Remote(srv.server_address[1])
    # The server's Throttle job keeps the level fresh; without one every start is refused.
    holder.call("write", path=["throttle", "level"], value={"level": "ok", "why": [], "at": datetime.now(timezone.utc).isoformat()})
    monkeypatch.setattr(bus, "call", lambda name, **args: remote.call(name, **args))
    yield srv
    srv.shutdown()


@pytest.fixture
def herdr_calls(monkeypatch):
    calls = []
    monkeypatch.setattr(herdr, "call", lambda *a: calls.append(a) or {"agent": a[2]})
    return calls


def test_with_the_server_down_no_agent_starts_and_the_refusal_says_how_to_bring_it_back(monkeypatch, herdr_calls):
    monkeypatch.setattr(server_status, "status", REAL_STATUS)
    monkeypatch.setattr(bus, "_bus", None)
    monkeypatch.setattr(bus, "_local", None)
    with pytest.raises(herdr.StartRefused, match=r"web server is down.*`coord start`"):
        herdr.start_agent("dev-1", "p1", "claude", ["--model", "x"])
    assert herdr_calls == []


def test_a_server_that_died_after_it_was_found_refuses_too(monkeypatch, herdr_calls):
    # A refused connection means nothing ran, so the client asks again, routed afresh; with no server coming it is down.
    monkeypatch.setattr(server_status, "status", REAL_STATUS)
    with pytest.raises(bus.Busy):
        bus.Remote(1).call("agent.start", agent="dev-1", pane="p1", kind="claude", args=[])
    monkeypatch.setattr(bus, "_bus", None)
    monkeypatch.setattr(bus, "_local", None)
    with pytest.raises(bus.ServerDown):
        bus.Client(wait=0.5).call("agent.start", agent="dev-1", pane="p1", kind="claude", args=[])
    assert herdr_calls == []


def test_a_start_while_the_server_comes_up_waits_rather_than_calling_it_down(monkeypatch, herdr_calls):
    """2026-11-01: a server op asked between a restart's stop and the new server publishing its port was refused at once."""
    monkeypatch.setattr(server_status, "status", REAL_STATUS)
    monkeypatch.setattr(bus, "_bus", None)
    monkeypatch.setattr(bus, "_local", None)
    client = bus.Client(wait=0.3)
    # A new server holds the lock before it publishes its port.
    holder = bus.Local()
    holder.hold()
    with pytest.raises(bus.Busy, match="no web server served"):
        client.call("agent.start", agent="dev-1", pane="p1", kind="claude", args=[])
    holder.held.close()
    # A planned restart holds the start lock across the gap before the new server takes the bus lock.
    with server_status.starting("a web restart"):
        with pytest.raises(bus.Busy):
            client.call("agent.start", agent="dev-1", pane="p1", kind="claude", args=[])
        monkeypatch.setattr(bus.Client.__init__, "__defaults__", (None, 0.3))
        with pytest.raises(herdr.StartRefused, match="nothing started"):
            herdr.start_agent("dev-1", "p1", "claude", [])
    with pytest.raises(bus.ServerDown):
        client.call("agent.start", agent="dev-1", pane="p1", kind="claude", args=[])
    assert herdr_calls == []


def test_the_throttles_restart_of_the_overwatcher_needs_no_server(monkeypatch, herdr_calls):
    monkeypatch.setattr(bus, "_bus", None)
    monkeypatch.setattr(bus, "_local", None)
    assert herdr.start_agent("overwatch", "p0", "claude", [], force=True) == {"agent": "overwatch"}
    assert herdr_calls == [("agent", "start", "overwatch", "--kind", "claude", "--pane", "p0", "--timeout", "60000")]


def test_a_start_goes_through_the_server_which_runs_it(server, herdr_calls):
    assert herdr.start_agent("dev-1", "p1", "claude", ["--model", "x"]) == {"agent": "dev-1"}
    assert herdr_calls == [("agent", "start", "dev-1", "--kind", "claude", "--pane", "p1", "--timeout", "60000", "--", "--model", "x")]


def test_the_server_refuses_a_start_at_the_soft_limit(server, herdr_calls):
    bus._bus.call("write", path=["throttle", "level"], value={"level": "soft", "why": ["swap 80%"], "at": datetime.now(timezone.utc).isoformat()})
    with pytest.raises(herdr.StartRefused, match=r"soft memory limit is reached \(swap 80%\)"):
        herdr.start_agent("dev-1", "p1", "claude", [])
    assert herdr_calls == []


def test_a_herdr_error_in_the_server_reaches_the_caller_as_one(server, monkeypatch):
    def fail(*a):
        raise herdr.HerdrError("agent_not_ready: trust the folder first")
    monkeypatch.setattr(herdr, "call", fail)
    with pytest.raises(herdr.HerdrError, match="agent_not_ready") as caught:
        herdr.start_agent("dev-1", "p1", "claude", [])
    assert not isinstance(caught.value, herdr.StartRefused)


def test_the_server_refuses_a_start_while_no_throttle_samples(server, herdr_calls):
    bus._bus.call("write", path=["throttle", "level"], value={"level": "ok", "why": [], "at": "2026-01-01T00:00:00+00:00"})
    with pytest.raises(herdr.StartRefused, match=r"Throttle has taken no sample.*unguarded"):
        herdr.start_agent("dev-1", "p1", "claude", [])
    assert herdr_calls == []


def test_a_start_waits_for_the_throttles_first_sample(server, herdr_calls, monkeypatch):
    from coordinator import limits

    bus._bus.call("write", path=["throttle", "level"], value={"level": "ok", "why": [], "at": "2026-01-01T00:00:00+00:00"})
    monkeypatch.setattr(limits, "FRESH_WAIT", 5)
    threading.Timer(0.5, lambda: bus._bus.call("write", path=["throttle", "level"], value={"level": "ok", "why": [], "at": datetime.now(timezone.utc).isoformat()})).start()
    assert herdr.start_agent("dev-1", "p1", "claude", []) == {"agent": "dev-1"}
