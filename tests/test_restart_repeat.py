"""Many real `web restart`s against a sandbox bus: each new server must answer on the bus port, with callers reading the bus
all the while. On 2026-11-01 about one restart in ten left a server serving its page while its bus port reset every
connection: the stopping server exited while the bus port it gave was still in flight to the restart, and macOS's collector
of descriptors in flight over Unix sockets shut the listener for good (FAILURES.md). The test makes that window wide on every
restart, as a busy machine does now and then: the restart's holder is slow to accept, and descriptors pass and close all the
while, which runs the collector."""
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from conftest import REAL_STATUS
from coordinator import bus, handoff, herdr, server, web

RESTARTS = 20
# Longer than a stopping server takes to exit once it has given its socket away.
HOLDER_LAG = 0.3
SERVER = Path(__file__).with_name("restart_server.py")


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Lagging:
    """The holder's listener, accepting each connection only after HOLDER_LAG."""

    def __init__(self, listener):
        self.listener = listener

    def accept(self):
        time.sleep(HOLDER_LAG)
        return self.listener.accept()


@pytest.fixture
def sandbox(tmp_path, monkeypatch):
    page, bus_port, sock = free_port(), free_port(), handoff.where()
    monkeypatch.setattr(web, "WEB", tmp_path / "web")
    monkeypatch.setattr(web, "PORT", page)
    monkeypatch.setattr(server, "status", REAL_STATUS)
    # This process is a client of the sandbox server, as `coord web restart` is of the live one.
    monkeypatch.setattr(bus, "_bus", None)
    monkeypatch.setattr(bus, "_local", None)
    serve = handoff._serve
    monkeypatch.setattr(handoff, "_serve", lambda listener, kept: serve(Lagging(listener), kept))
    pids = []

    def run_in(pane, command):
        # Started by a shell that exits, as in a pane, so the server is never this test's own child left a zombie.
        out = subprocess.run(["sh", "-c", f'"{sys.executable}" "$0" {page} {bus_port} "$1" "$2" >> "$1/events.log" 2>&1 & echo $!',
                              str(SERVER), str(web.WEB), str(sock)], capture_output=True, text=True, check=True)
        pids.append(int(out.stdout))

    monkeypatch.setattr(herdr, "run_in", run_in)
    monkeypatch.setattr(herdr, "bare_shell", lambda pane: True)
    server.record("sandbox", page, True, "t")
    yield page
    for pid in pids:
        if server.alive(pid):
            subprocess.run(["kill", "-KILL", str(pid)])


def collect(done: threading.Event) -> None:
    # A descriptor passed and closed unread is what runs the collector of descriptors in flight.
    while not done.is_set():
        a, b = socket.socketpair()
        with socket.socket() as s:
            socket.send_fds(a, [b"x"], [s.fileno()])
        a.close()
        b.close()
        time.sleep(0.01)


def test_every_restart_brings_up_a_server_whose_bus_answers(sandbox):
    page = sandbox
    web.start(page, local=True)
    errors, downs, done = [], [], threading.Event()

    def caller():
        # A Watcher's reads through the restarts: each waits for the next server, and is never reset.
        while not done.is_set():
            try:
                bus.read(["version"])
            except (OSError, bus.Refused) as e:
                errors.append(f"{type(e).__name__}: {e}")
            time.sleep(0.02)

    def watcher():
        # What every Watcher and the Stop hook ask: never down while restarts run.
        while not done.is_set():
            if (now := server.status()).down:
                downs.append(now.why)
            time.sleep(0.05)

    threads = [threading.Thread(target=t, daemon=True) for t in (caller, watcher)]
    threads.append(threading.Thread(target=collect, args=(done,), daemon=True))
    for thread in threads:
        thread.start()
    try:
        for n in range(RESTARTS):
            assert web.restart()["web"] == "restarted", f"restart {n + 1}"
            assert server.status().state == server.UP, f"restart {n + 1}: the new server's bus does not answer"
    finally:
        done.set()
        for thread in threads:
            thread.join(5)
        web.stop(page)
    assert errors == [], f"{len(errors)} bus calls failed across {RESTARTS} restarts, first: {errors[0]}"
    assert downs == [], f"status read down {len(downs)} times across {RESTARTS} restarts, first: {downs[0]}"
    events = (web.WEB / "events.log").read_text()
    assert events.count("web=serving") == RESTARTS + 1 and "handoff-flushed" not in events
