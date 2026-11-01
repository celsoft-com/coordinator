"""server.status(): the one answer to "is the web server up", against each window FAILURES.md names."""
import json
import os
import socket
import struct
import subprocess
import sys
import threading
import time

import pytest

from coordinator import bus, busserver, herdr, server
from conftest import REAL_STATUS


@pytest.fixture(autouse=True)
def real_status(monkeypatch):
    monkeypatch.setattr(server, "status", REAL_STATUS)
    # This process is a client, as a Watcher or a hook is, unless a test makes it the server.
    monkeypatch.setattr(bus, "_bus", None)
    monkeypatch.setattr(bus, "_local", None)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def publish(pid, port):
    bus.SERVER.parent.mkdir(parents=True, exist_ok=True)
    bus.SERVER.write_text(json.dumps({"pid": pid, "port": port}))


@pytest.fixture
def holding():
    """The bus lock held, as a server holds it for life."""
    holder = bus.Local(seed=False)
    holder.hold()
    yield holder
    holder.held.close()


@pytest.fixture
def serving(holding, monkeypatch):
    """A real bus server in this process, published in server.json; its handlers run ops on the bus it holds."""
    monkeypatch.setattr(bus, "_bus", holding)
    srv = busserver.make(0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    publish(os.getpid(), srv.server_address[1])
    yield srv
    srv.shutdown()
    srv.server_close()


def read_request(conn):
    """The whole request, headers and body: urllib sends them apart, so one recv may hold only the headers."""
    data = b""
    while b"\r\n\r\n" not in data:
        data += conn.recv(65536)
    head, body = data.split(b"\r\n\r\n", 1)
    length = int(next((line.split(b":")[1] for line in head.split(b"\r\n") if line.lower().startswith(b"content-length")), b"0"))
    while len(body) < length:
        body += conn.recv(65536)


def resetting_listener():
    """A port that accepts and resets every connection once it has read the request, like the listener macOS shut (FAILURES.md)."""
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen()

    def reset():
        while True:
            try:
                conn, _ = listener.accept()
            except OSError:
                return
            read_request(conn)
            conn.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            conn.close()

    threading.Thread(target=reset, daemon=True).start()
    return listener


def hold_start_lock_in_process(who):
    """The start lock held by another process, as `web restart` holds it; returns that process."""
    code = ("import sys, time; from coordinator import mainlock; from pathlib import Path\n"
            "with mainlock.held(Path(sys.argv[1]), 'start', sys.argv[2], 1):\n    print('held', flush=True); time.sleep(60)")
    proc = subprocess.Popen([sys.executable, "-c", code, str(server.START_LOCK), who], stdout=subprocess.PIPE, text=True)
    assert proc.stdout.readline().strip() == "held"
    return proc


def test_with_nothing_running_it_is_down():
    now = server.status()
    assert now.state == server.DOWN and now.down and now.why == "no web server holds the bus"


def test_a_published_server_whose_bus_answers_is_up_whatever_its_page_port(serving):
    server.record("w9:p1", free_port(), True, "t")
    now = server.status()
    assert now.state == server.UP and now.pid == os.getpid() and now.bus_port == serving.server_address[1]
    # The page port is reported, never used to decide.
    assert now.page is False


def test_a_page_that_serves_while_its_bus_port_resets_every_connection_is_down(holding):
    # 2026-11-01: a restarted server served its page while its bus port reset every connection, and nothing reported it.
    listener, page = resetting_listener(), socket.socket()
    page.bind(("127.0.0.1", 0))
    page.listen()
    server.record("w9:p1", page.getsockname()[1], True, "t")
    try:
        publish(os.getpid(), listener.getsockname()[1])
        now = server.status()
        assert now.state == server.DOWN and now.page and "does not answer" in now.why and now.pane == "w9:p1"
    finally:
        listener.close()
        page.close()


def test_a_server_that_holds_the_bus_but_has_not_published_is_starting(holding):
    now = server.status()
    assert now.state == server.STARTING and "not published" in now.why


def test_a_restart_holding_the_start_lock_is_restarting_until_its_process_dies():
    proc = hold_start_lock_in_process("a web restart")
    try:
        now = server.status()
        assert now.state == server.RESTARTING and "a web restart since" in now.why
    finally:
        proc.kill()
        proc.wait()
    # A restart killed mid-way: the kernel drops its lock, and the files and ports alone decide.
    assert server.status().state == server.DOWN


def test_a_start_holding_the_start_lock_is_starting():
    with server.starting("a web start"):
        assert server.status().state == server.STARTING


def test_a_start_lock_held_past_the_restart_time_no_longer_hides_an_outage(monkeypatch):
    with server.starting("a web restart"):
        assert server.status().state == server.RESTARTING
        monkeypatch.setattr(server, "RESTART_SECONDS", -1)
        assert server.status().state == server.DOWN


def test_an_old_server_still_alive_after_the_hand_off_is_restarting_never_up_or_down(holding):
    # The stopping server gave its socket away and drains: its pid lives and server.json names it, but its port answers nothing.
    port = free_port()
    publish(os.getpid(), port)
    with server.starting("a web restart"):
        assert server.status().state == server.RESTARTING
    assert server.status().state == server.DOWN


def test_a_recycled_pid_in_a_record_left_behind_is_no_server():
    # A server that crashed left server.json; its pid now belongs to an unrelated process, and nothing holds the bus.
    other = subprocess.Popen(["sleep", "30"])
    try:
        publish(other.pid, free_port())
        assert server.published() is None and server.status().state == server.DOWN
        # And the client reaches the bus under its lock, not the stranger's port.
        assert isinstance(bus.Client().route(), bus.Local)
    finally:
        other.kill()
        other.wait()


def test_a_stopping_server_removes_its_record_but_never_anothers():
    publish(os.getpid(), 1)
    bus.unpublish()
    assert not bus.SERVER.exists()
    publish(os.getpid() + 1, 1)
    bus.unpublish()
    assert bus.SERVER.exists()


def test_status_never_waits_on_the_bus_it_checks(holding):
    # A new server holds the bus unpublished and a restart holds the start lock: a bus read would wait 30 seconds here.
    with server.starting("a web restart"):
        began = time.monotonic()
        assert server.status().state == server.RESTARTING
        assert time.monotonic() - began < 1
    began = time.monotonic()
    assert server.status().state == server.STARTING and time.monotonic() - began < 1


def test_a_server_op_waits_while_a_restart_is_planned_and_is_refused_as_down_only_once_it_ends(monkeypatch):
    calls = []
    monkeypatch.setattr(herdr, "call", lambda *a: calls.append(a))
    proc = hold_start_lock_in_process("a web restart")
    try:
        with pytest.raises(bus.Busy):
            bus.Client(wait=0.5).call("agent.start", agent="dev-1", pane="p1", kind="claude", args=[])
        monkeypatch.setattr(bus.Client.__init__, "__defaults__", (None, 0.5))
        with pytest.raises(herdr.StartRefused, match="nothing started"):
            herdr.start_agent("dev-1", "p1", "claude", [])
    finally:
        proc.kill()
        proc.wait()
    began = time.monotonic()
    with pytest.raises(bus.ServerDown, match="no web server holds the bus"):
        bus.Client(wait=30).call("agent.start", agent="dev-1", pane="p1", kind="claude", args=[])
    # Down is decided at once, never after the Client's whole wait.
    assert time.monotonic() - began < 2 and calls == []
    assert herdr.start_refusal() == herdr.SERVER_DOWN
    with pytest.raises(herdr.StartRefused) as refused:
        herdr.start_agent("dev-1", "p1", "claude", [])
    assert str(refused.value) == herdr.SERVER_DOWN


def test_an_ordinary_op_never_reads_as_down():
    # With no server the client runs ordinary ops on the file itself; only a server op needs a server.
    bus.Local(seed=False).call("write", path=["x"], value=1)
    assert bus.Client(wait=0.5).call("read", path=["x"]) == 1


class Canned:
    """A listener that answers each request one way."""

    def __init__(self, how):
        self.listener = socket.socket()
        self.listener.bind(("127.0.0.1", 0))
        self.listener.listen()
        self.port = self.listener.getsockname()[1]
        self.how = how
        threading.Thread(target=self.serve, daemon=True).start()

    def serve(self):
        while True:
            try:
                conn, _ = self.listener.accept()
            except OSError:
                return
            read_request(conn)
            if self.how == "reset":
                conn.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            elif self.how == "half":
                conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{\"res")
                conn.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            elif self.how == "slow":
                time.sleep(1)
            else:
                code, body = self.how
                conn.sendall(f"HTTP/1.1 {code} X\r\nContent-Length: {len(body)}\r\n\r\n".encode() + body)
            conn.close()

    def close(self):
        self.listener.close()


@pytest.mark.parametrize("how, outcome", [
    ("refused", bus.Busy),
    ("reset", bus.Unanswered),
    ("half", bus.Unanswered),
    ("slow", bus.Unanswered),
    ((409, b'{"error": "no such agent"}'), bus.Refused),
    ((500, b""), bus.Refused),
    ((500, b"<html>oops</html>"), bus.Refused),
])
def test_every_transport_outcome_is_one_of_three(how, outcome):
    if how == "refused":
        port, canned = free_port(), None
    else:
        canned = Canned(how)
        port = canned.port
    try:
        with pytest.raises(outcome) as raised:
            bus.Remote(port, timeout=0.3).call("read", path=["x"])
        assert type(raised.value) in (bus.Busy, bus.Unanswered, bus.Refused)
        if outcome is bus.Refused:
            assert not isinstance(raised.value, bus.Busy)
    finally:
        if canned:
            canned.close()


def test_a_stopping_server_withdraws_from_routing_before_it_gives_its_socket_away(serving, monkeypatch):
    # finding 4: once the socket is given, the old pid must route no client, so nothing waits on its exit.
    seen = []
    monkeypatch.setattr(server.handoff, "give", lambda sock: seen.append((server.published(), server.leaving())) or True)
    assert server.published()["pid"] == os.getpid()
    assert server._stopping(serving) is True
    (routed, leaving), = seen
    assert routed is None and leaving["pid"] == os.getpid()


def test_a_stopping_server_is_down_and_routes_every_client_under_the_lock(holding):
    publish(os.getpid(), free_port())
    bus.withdraw()
    assert json.loads(bus.SERVER.read_text())["state"] == bus.STOPPING
    now = server.status()
    assert now.state == server.DOWN and now.why == f"pid {os.getpid()} is stopping" and now.pid == os.getpid()
    assert isinstance(bus.Client().route(), bus.Local)
    # Under a restart's start lock it reads as restarting, never down.
    with server.starting("a web restart"):
        assert server.status().state == server.RESTARTING


def test_withdraw_never_touches_another_servers_record():
    publish(os.getpid() + 1, 1)
    bus.withdraw()
    assert "state" not in json.loads(bus.SERVER.read_text())
