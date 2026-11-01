"""A client gone mid-request is one quiet line on either server, and no op is ever applied twice: driven over real HTTP."""
import json
import os
import socket
import struct
import threading
import time

import pytest

from conftest import register
from coordinator import bus, busserver, web


def serve(server):
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server.server_address[1]


@pytest.fixture
def bus_server(monkeypatch):
    # Holding the bus and published as the live server is, so bus.Client routes to it over HTTP.
    bus._bus.hold()
    server = busserver.make(0)
    port = serve(server)
    bus.SERVER.parent.mkdir(parents=True, exist_ok=True)
    bus.SERVER.write_text(json.dumps({"pid": os.getpid(), "port": port}))
    monkeypatch.setattr(bus, "_local", None)
    yield port
    server.shutdown()
    server.server_close()
    bus._bus.held.close()


@pytest.fixture
def counted(monkeypatch):
    """An op that counts each run, pausing between started and go when a test needs to act while it runs."""
    runs, started, go = [], threading.Event(), threading.Event()
    go.set()

    def count(state, caller, sleep=0):
        started.set()
        go.wait(5)
        time.sleep(sleep)
        runs.append(1)
        return len(runs)

    monkeypatch.setitem(bus.OPS, "test.count", (count, True))
    return runs, started, go


def raw_post(port, path, body, headers=()):
    data = json.dumps(body).encode()
    head = [f"POST {path} HTTP/1.1", f"Host: 127.0.0.1:{port}", "Content-Type: application/json", f"Content-Length: {len(data)}", *headers]
    return ("\r\n".join(head) + "\r\n\r\n").encode() + data


def hang_up(sock):
    # A reset, as a killed process leaves: the server's next write fails at once.
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
    sock.close()


def output(capsys, want, seconds=5):
    out = err = ""
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        got = capsys.readouterr()
        out, err = out + got.out, err + got.err
        if want in out or want in err:
            break
        time.sleep(0.05)
    return out, err


def test_a_client_gone_before_its_op_reply_is_one_quiet_line(bus_server, counted, capsys):
    # 2026-11-01 06:54: a Watcher stopped during a web restart left a BrokenPipeError traceback in events.log.
    runs, started, go = counted
    go.clear()
    sock = socket.create_connection(("127.0.0.1", bus_server))
    sock.sendall(raw_post(bus_server, "/bus", {"op": "test.count", "args": {}}))
    assert started.wait(5)
    hang_up(sock)
    go.set()
    out, err = output(capsys, "client-gone")
    assert "bus=client-gone" in out and 'doing="op test.count"' in out and "caller=system" in out
    assert out.count("client-gone") == 1 and "Traceback" not in err and "Traceback" not in out
    assert runs == [1]


def test_a_client_gone_mid_tool_call_names_the_tool_and_its_agent(bus_server, counted, capsys, monkeypatch):
    runs, started, go = counted
    monkeypatch.setitem(busserver.TOOLS, "test.count", ("counts", busserver.NO_ARGS))
    token = register(("w1", "maintenance", "maint:x", "maintainer"))["w1"]
    go.clear()
    sock = socket.create_connection(("127.0.0.1", bus_server))
    call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "test.count", "arguments": {}}}
    sock.sendall(raw_post(bus_server, "/mcp", call, [f"Authorization: Bearer {token}"]))
    assert started.wait(5)
    hang_up(sock)
    go.set()
    out, err = output(capsys, "client-gone")
    assert 'doing="mcp tools/call test.count"' in out and "caller=w1" in out and "Traceback" not in err
    assert runs == [1]


def test_a_client_gone_while_the_page_reads_its_form_is_one_quiet_line(capsys):
    server = web.make_server(0, None)
    port = serve(server)
    try:
        sock = socket.create_connection(("127.0.0.1", port))
        head = [f"POST /pair HTTP/1.1", f"Host: 127.0.0.1:{port}", f"Origin: http://127.0.0.1:{port}", "Content-Length: 500"]
        sock.sendall(("\r\n".join(head) + "\r\n\r\ncode=AB").encode())
        time.sleep(0.2)
        hang_up(sock)
        out, err = output(capsys, "client-gone")
        assert "web=client-gone" in out and 'doing="POST /pair"' in out and "caller=unpaired" in out
        assert "Traceback" not in err
    finally:
        server.shutdown()
        server.server_close()


def test_a_real_error_still_shows_its_traceback(bus_server, capsys, monkeypatch):
    def broken(self, data):
        raise RuntimeError("boom")

    monkeypatch.setattr(busserver.BusHandler, "handle_op", broken)
    sock = socket.create_connection(("127.0.0.1", bus_server))
    sock.sendall(raw_post(bus_server, "/bus", {"op": "read", "args": {"path": []}}))
    out, err = output(capsys, "RuntimeError: boom")
    sock.close()
    assert "Traceback" in err and "RuntimeError: boom" in err and "client-gone" not in out


def test_an_op_whose_reply_times_out_runs_once_and_is_not_asked_again(bus_server, counted, monkeypatch):
    runs, _, _ = counted
    monkeypatch.setattr(bus, "TIMEOUT", 0.3)
    with pytest.raises(bus.Unanswered, match="test.count .*may have run, so it was not asked again"):
        bus.Client(wait=10).call("test.count", sleep=1)
    time.sleep(1.5)
    assert runs == [1]


def test_an_op_whose_connection_is_cut_mid_reply_runs_once_and_is_not_asked_again(bus_server, counted, monkeypatch):
    runs, _, _ = counted
    real = busserver.BusHandler.reply

    def cut(self, code, data):
        if self.doing == "op test.count":
            return self.connection.shutdown(socket.SHUT_RDWR)
        real(self, code, data)

    monkeypatch.setattr(busserver.BusHandler, "reply", cut)
    with pytest.raises(bus.Unanswered):
        bus.Client(wait=10).call("test.count")
    time.sleep(0.3)
    assert runs == [1]
    # Unanswered is an OSError, so a Watcher rides it out as it does any lost connection.
    assert issubclass(bus.Unanswered, OSError) and not issubclass(bus.Unanswered, bus.Busy)


def test_a_server_op_past_its_timeout_runs_once_and_is_not_asked_again(bus_server, monkeypatch):
    # agent.start waits on Herdr with its own timeout: a start that outlives it must never be started a second time.
    runs = []

    def slow_start():
        time.sleep(1)
        runs.append(1)
        return {"started": len(runs)}

    monkeypatch.setitem(bus.SERVER_OPS, "test.start", (slow_start, 0.3))
    with pytest.raises(bus.Unanswered):
        bus.Client(wait=10).call("test.start")
    time.sleep(1.5)
    assert runs == [1]


def test_only_an_op_that_never_reached_the_server_is_asked_again(bus_server, counted):
    # The one retry, a refused connection or a busy lock, comes before anything ran: this op runs once and answers once.
    runs, _, _ = counted
    assert bus.Client(wait=10).call("test.count") == 1 and runs == [1]
