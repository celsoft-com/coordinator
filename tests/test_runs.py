import json
import subprocess
import threading

import pytest

from conftest import inbox, register
from coordinator import actions, bus, runs
from coordinator.effort import Effort

from test_core import dirs  # noqa: F401
from test_identity import mcp, served  # noqa: F401


def tool(port, token, name, arguments):
    reply = mcp(port, {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}}, token)[1]["result"]
    text = reply["content"][0]["text"]
    try:
        return reply["isError"], json.loads(text)
    except ValueError:
        return reply["isError"], text


@pytest.fixture
def held(monkeypatch):
    """actions.execute held until release is set, then answering with what answer holds."""
    release, answer, calls = threading.Event(), {"code": 0, "out": '{"landed": "abc"}', "err": ""}, []

    def execute(words, env):
        calls.append(words)
        release.wait(10)
        return subprocess.CompletedProcess(words, answer["code"], answer["out"], answer["err"])

    monkeypatch.setattr(actions, "execute", execute)
    yield release, answer, calls
    release.set()
    runs.wait(5)


def test_a_land_answers_at_once_with_its_run_id_and_its_result_comes_to_the_inbox_and_journal(served, dirs, held):  # noqa: F811
    release, _, calls = held
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    error, value = tool(served, token, "land", {"agent": "w1", "effort": "maintenance:fix"})
    assert not error and value["running"] and value["run"].startswith("r"), value
    run = value["run"]
    # The same worker again while it runs is refused, naming the run.
    error, text = tool(served, token, "land", {"agent": "w1", "effort": "maintenance:fix"})
    assert error and run in text and "already running" in text
    release.set()
    runs.wait(5)
    assert calls == [["--effort", "maintenance:fix", "land", "w1"]]
    told = [m for m in inbox("overwatch") if m.startswith(run)]
    assert told and "done" in told[0] and '"landed": "abc"' in told[0]
    events = [e["event"] for e in Effort.maintenance("fix").journal(10)]
    assert events[-2:] == ["land-started", "land-done"]
    assert bus.call("run.list")[-1]["state"] == "done"


def test_a_refused_land_is_reported_with_why(served, dirs, held):  # noqa: F811
    release, answer, _ = held
    answer.update(code=1, out="", err="w1 has uncommitted changes")
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    run = tool(served, token, "land", {"agent": "w1", "effort": "maintenance:fix"})[1]["run"]
    release.set()
    runs.wait(5)
    assert any(m.startswith(f"{run} land agent=w1: refused: w1 has uncommitted changes") for m in inbox("overwatch"))
    entry = Effort.maintenance("fix").journal(1)[0]
    assert entry["event"] == "land-refused" and entry["why"] == "w1 has uncommitted changes"


def test_a_land_its_caller_may_not_make_is_refused_at_once(served, dirs, held):  # noqa: F811
    token = register(("coord-x", "coordinator", "x", "overwatch"))["coord-x"]
    error, text = tool(served, token, "land", {"agent": "w1"})
    assert error and "not for a coordinator" in text and not held[2]


def test_any_tool_still_running_near_the_cut_answers_with_its_run_id(served, dirs, held, monkeypatch):  # noqa: F811
    monkeypatch.setattr(runs, "ANSWER_SECONDS", 0.2)
    release, answer, _ = held
    answer["out"] = '{"spawned": "w2"}'
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    error, value = tool(served, token, "spawn", {"repo": "/r", "task": "t", "effort": "maintenance:fix"})
    assert not error and value["running"], value
    release.set()
    runs.wait(5)
    assert any(m.startswith(f"{value['run']} spawn") and '"spawned": "w2"' in m for m in inbox("overwatch"))


def test_a_tool_that_finishes_in_time_answers_as_it_always_did(served, dirs, held):  # noqa: F811
    release, answer, _ = held
    release.set()
    answer["out"] = '{"agent": "w1"}'
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    assert tool(served, token, "status", {}) == (False, {"agent": "w1"})
    assert not bus.call("run.list")


def test_a_run_cut_off_by_a_server_restart_is_told_to_its_caller(dirs):  # noqa: F811
    register(("overwatch", "overwatch", "", None))
    run = bus.call("run.detach", tool="land", key="agent=w1", to="overwatch", effort="maintenance:fix")
    runs.restarted()
    assert bus.call("run.list")[-1]["state"] == "lost"
    assert any(m.startswith(f"{run['id']} land agent=w1: lost") for m in inbox("overwatch"))
    assert Effort.maintenance("fix").journal(1)[0]["event"] == "land-lost"


def test_only_the_web_server_records_runs(dirs):  # noqa: F811
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    with pytest.raises(bus.Refused):
        bus.get().call("run.detach", auth=(token, None), tool="land", key="", to="overwatch")
