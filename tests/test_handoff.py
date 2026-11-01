"""A planned restart keeps the bus port open: a tool call made between the old server and the new one is answered."""
import json
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

from conftest import register
from coordinator import busserver, handoff, server


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def serve(port):
    server = busserver.make(port)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def whoami(port, token, out):
    message = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "whoami", "arguments": {}}}
    request = urllib.request.Request(f"http://127.0.0.1:{port}/mcp", data=json.dumps(message).encode(), method="POST",
                                     headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(request, timeout=20) as r:
            out.append(json.loads(json.loads(r.read())["result"]["content"][0]["text"])["id"])
    except (urllib.error.URLError, OSError) as e:
        out.append(e)


def call_during(port, token):
    out = []
    thread = threading.Thread(target=whoami, args=(port, token, out))
    thread.start()
    time.sleep(0.5)
    return thread, out


def test_a_tool_call_made_while_a_restart_holds_the_port_is_answered_by_the_next_server():
    token = register(("conv-api", "dev", "conv", "coord-conv"))["conv-api"]
    port = free_port()
    with handoff.hold():
        old = serve(port)
        before = []
        whoami(port, token, before)
        assert before == ["conv-api"]
        assert server._stopping(old)
        old.server_close()
        # Between the servers: the call connects, and waits rather than being refused.
        thread, out = call_during(port, token)
        assert out == [] and thread.is_alive()
        new = serve(port)
    try:
        thread.join(10)
        assert out == ["conv-api"]
    finally:
        new.shutdown()
        new.server_close()


def test_the_held_port_outlives_the_process_that_gave_it():
    # In a restart the old server is another process, which exits once it has given the socket away.
    token = register(("conv-api", "dev", "conv", "coord-conv"))["conv-api"]
    port = free_port()
    with handoff.hold():
        script = ("import socket, sys; from pathlib import Path; from coordinator import handoff; s = socket.socket(); "
                  "s.bind(('127.0.0.1', int(sys.argv[1]))); s.listen(128); sys.exit(0 if handoff.give(s, Path(sys.argv[2])) else 1)")
        assert subprocess.run([sys.executable, "-c", script, str(port), str(handoff.where())], timeout=20).returncode == 0
        thread, out = call_during(port, token)
        assert out == [] and thread.is_alive()
        new = serve(port)
    try:
        thread.join(10)
        assert out == ["conv-api"] and new.server_address[1] == port
    finally:
        new.shutdown()
        new.server_close()


def test_a_plain_stop_closes_the_port():
    port = free_port()
    old = serve(port)
    assert not server._stopping(old)
    old.server_close()
    with socket.socket() as s:
        assert s.connect_ex(("127.0.0.1", port)) != 0


def test_a_start_with_no_restart_holding_the_port_binds_it_afresh():
    port = free_port()
    with handoff.hold():
        server = serve(port)
    try:
        assert server.server_address[1] == port
    finally:
        server.shutdown()
        server.server_close()


def test_a_stopping_server_finishes_the_requests_it_took_before_it_exits():
    answering = busserver.Answering()
    with answering:
        assert not answering.drained(0.1)
    assert answering.drained(0.1)


def lagging_holder(monkeypatch, seconds=1.0):
    # The restart's holder slow to accept, so what a giver sends sits unreceived (test_restart_repeat.Lagging).
    serve = handoff._serve

    class Lagging:
        def __init__(self, listener):
            self.listener = listener

        def accept(self):
            time.sleep(seconds)
            return self.listener.accept()

    monkeypatch.setattr(handoff, "_serve", lambda listener, kept: serve(Lagging(listener), kept))


def run_collector():
    # Passing a descriptor and closing it unread runs macOS's collector of descriptors in flight over Unix sockets.
    a, b = socket.socketpair()
    with socket.socket() as s:
        socket.send_fds(a, [b"x"], [s.fileno()])
    a.close()
    b.close()


GIVE_AND_EXIT = ("import socket, sys; from pathlib import Path; from coordinator import handoff; s = socket.socket(); "
                 "s.bind(('127.0.0.1', int(sys.argv[1]))); s.listen(128); {give}")


def test_a_giver_that_exits_at_once_leaves_a_port_the_next_server_answers_on(monkeypatch):
    # 2026-11-01: the stopping server exited before the holder took what it sent, the collector shut the listener, and the
    # next server served its page while its bus port reset every connection. give now returns only once the holder has it.
    token = register(("conv-api", "dev", "conv", "coord-conv"))["conv-api"]
    lagging_holder(monkeypatch)
    port = free_port()
    with handoff.hold():
        give = "sys.exit(0 if handoff.give(s, Path(sys.argv[2])) else 1)"
        assert subprocess.run([sys.executable, "-c", GIVE_AND_EXIT.format(give=give), str(port), str(handoff.where())], timeout=20).returncode == 0
        run_collector()
        new = serve(port)
    try:
        out = []
        whoami(port, token, out)
        assert out == ["conv-api"]
    finally:
        new.shutdown()
        new.server_close()


def test_a_listener_the_kernel_shut_is_refused_and_the_port_bound_afresh(monkeypatch, capsys):
    # What the old give left: sent, then the giver gone before the holder received it, and the collector run meanwhile.
    token = register(("conv-api", "dev", "conv", "coord-conv"))["conv-api"]
    lagging_holder(monkeypatch)
    port = free_port()
    with handoff.hold():
        give = "c = socket.socket(socket.AF_UNIX); c.connect(sys.argv[2]); socket.send_fds(c, [b'give'], [s.fileno()]); c.close()"
        subprocess.run([sys.executable, "-c", GIVE_AND_EXIT.format(give=give), str(port), str(handoff.where())], timeout=20, check=True)
        run_collector()
        new = serve(port)
    try:
        assert "bus=handoff-flushed" in capsys.readouterr().out
        out = []
        whoami(port, token, out)
        assert out == ["conv-api"]
    finally:
        new.shutdown()
        new.server_close()
