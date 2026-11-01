import os
import threading
import time

import pytest

from conftest import register
from coordinator import bus, committer, runs, server, stopgate, system

from test_core import dirs  # noqa: F401
from test_identity import served  # noqa: F401
from test_runs import held, tool  # noqa: F401


@pytest.fixture
def published(monkeypatch):
    """A running server as server.json names it; the pids SIGTERM was sent to."""
    killed = []
    monkeypatch.setattr(server, "published", lambda: None if killed else {"pid": 4242, "port": 1})
    monkeypatch.setattr(os, "kill", lambda pid, sig: killed.append(pid))
    monkeypatch.setattr(server, "GATE_POLL", 0.05)
    return killed


def landing(port):
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    error, value = tool(port, token, "land", {"agent": "w1", "effort": "maintenance:fix"})
    assert not error and value["running"], value
    return token, value["run"]


def reached(step):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if any(step in r.doing() for r in list(runs._running.values())):
            return
        time.sleep(0.02)
    raise AssertionError(f"no run reached {step}")


def test_a_web_stop_is_refused_naming_the_land_under_way_and_its_step_and_stops_once_it_ends(served, dirs, held, published):  # noqa: F811
    release, answer, _ = held
    answer["doing"] = "l1 tested, next fast-forwarded (since 12:00)"
    _, run = landing(served)
    reached("tested")
    with pytest.raises(SystemExit, match=rf"a web stop refused: under way in the web server: the run land agent=w1: {run}, l1 tested, next fast-forwarded \(since"):
        server.stop()
    assert published == []
    release.set()
    runs.wait(5)
    assert server.stop() == {"web": "stopped", "pid": 4242, "pane": None} and published == [4242]


def test_once_a_stop_has_closed_the_gate_no_land_or_change_to_main_starts(served, dirs, held, published):  # noqa: F811
    assert server.stop()["web"] == "stopped"
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    error, text = tool(served, token, "land", {"agent": "w1", "effort": "maintenance:fix"})
    assert error and "a web stop is stopping the web server" in text
    with pytest.raises(bus.Refused) as refused:
        bus.call("main.change", kind="land", args={})
    assert system.LandError.of(str(refused.value)).kind == "busy"
    with pytest.raises(bus.Refused, match="a web stop is stopping the web server, so main.change design-save"):
        bus.call("main.change", kind="design-save", args={"message": "m"})


def test_a_change_to_main_under_way_refuses_a_restart_too(dirs, monkeypatch, published):  # noqa: F811
    inside, release = threading.Event(), threading.Event()
    monkeypatch.setattr(committer, "RUN", lambda root, kind, args: inside.set() or release.wait(5) or "saved")
    worker = threading.Thread(target=bus.call, args=("main.change",), kwargs={"kind": "design-save", "args": {"message": "m"}})
    worker.start()
    inside.wait(5)
    try:
        with pytest.raises(SystemExit, match=r"a web restart refused: under way in the web server: main.change design-save \(an architect save\)"):
            server.restart()
    finally:
        release.set()
        worker.join(5)
    assert published == []


def test_with_wait_a_stop_waits_for_the_land_to_end_instead(served, dirs, held, published):  # noqa: F811
    release, _, _ = held
    landing(served)
    threading.Timer(0.5, release.set).start()
    assert server.stop(wait=10)["web"] == "stopped" and published == [4242]


def test_a_wait_that_runs_out_is_refused_saying_how_long_it_waited(dirs, published):  # noqa: F811
    stopgate.enter("the run land agent=w2")
    with pytest.raises(SystemExit, match=r"the run land agent=w2; run it again once it ends, or pass --wait SECONDS \(waited 0.2 seconds\)"):
        server.stop(wait=0.2)
    assert published == []


def test_a_restart_that_fails_before_its_kill_leaves_the_gate_open(dirs, monkeypatch, published):  # noqa: F811
    def busy(who):
        raise SystemExit("the web server's start is held by another restart")

    monkeypatch.setattr(server, "starting", busy)
    with pytest.raises(SystemExit, match="held by another restart"):
        server.restart()
    assert published == []
    stopgate.leave(stopgate.enter("a later land"))


def test_a_server_from_before_the_gate_is_stopped_as_before(dirs, monkeypatch, published):  # noqa: F811
    monkeypatch.delitem(bus.SERVER_OPS, "web.close")
    assert server.stop()["web"] == "stopped" and published == [4242]


def test_with_no_server_a_stop_has_nothing_to_close(dirs, monkeypatch):  # noqa: F811
    monkeypatch.setattr(server, "published", lambda: None)
    stopgate.enter("a land in a server that is gone")
    assert server.stop() == {"web": "not running"}
