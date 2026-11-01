import json
import os
import subprocess
import threading
import time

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


def last():
    """The newest run's full record, read by its id as run.list's summary names it."""
    return bus.call("run.list", id=bus.call("run.list")[0]["id"])


@pytest.fixture
def held(monkeypatch):
    """actions.execute held until release is set, then answering with what answer holds."""
    release, answer, calls = threading.Event(), {"code": 0, "out": '{"landed": "abc"}', "err": "", "doing": "no Landing opened yet"}, []

    def execute(words, env, timeout=actions.TIMEOUT):
        calls.append(words)
        answer["timeout"], answer["env"] = timeout, env
        release.wait(10)
        return subprocess.CompletedProcess(words, answer["code"], answer["out"], answer["err"])

    monkeypatch.setattr(actions, "execute", execute)
    # A fake slow land's step, as a real one reads its Landing's phase (landings.doing).
    monkeypatch.setitem(runs.DOING, "land", lambda key, state=None: answer["doing"])
    # A tool naming a page that does not exist is refused before it runs (pages.py).
    Effort.open_maintenance("fix")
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
    events = [e["event"] for e in Effort.open_maintenance("fix").journal(10)]
    assert events[-2:] == ["land-started", "land-done"]
    assert last()["state"] == "done"


def test_a_refused_land_is_reported_with_why(served, dirs, held):  # noqa: F811
    release, answer, _ = held
    answer.update(code=1, out="", err="w1 has uncommitted changes")
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    run = tool(served, token, "land", {"agent": "w1", "effort": "maintenance:fix"})[1]["run"]
    release.set()
    runs.wait(5)
    assert any(m.startswith(f"{run} land agent=w1: refused: w1 has uncommitted changes") for m in inbox("overwatch"))
    entry = Effort.open_maintenance("fix").journal(1)[0]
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
    Effort.open_maintenance("fix")
    run = bus.call("run.detach", tool="land", key="agent=w1", to="overwatch", effort="maintenance:fix")
    runs.restarted()
    assert last()["state"] == "lost"
    assert any(m.startswith(f"{run['id']} land agent=w1: lost") for m in inbox("overwatch"))
    assert Effort.open_maintenance("fix").journal(1)[0]["event"] == "land-lost"


def test_only_the_web_server_records_runs(dirs):  # noqa: F811
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    with pytest.raises(bus.Refused):
        bus.get().call("run.detach", auth=(token, None), tool="land", key="", to="overwatch")


def wait_for(check, seconds=5):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if found := check():
            return found
        time.sleep(0.02)
    raise AssertionError("never happened")


@pytest.fixture
def quick(monkeypatch):
    monkeypatch.setattr(runs, "STILL_SECONDS", 0.2)
    monkeypatch.setattr(runs, "STILL_EVERY", 0.2)


def test_a_long_land_tells_its_caller_it_is_still_running_and_its_last_step(served, dirs, held, quick):  # noqa: F811
    release, answer, _ = held
    answer["doing"] = "l1 rebased, next tested (since 12:00)"
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    run = tool(served, token, "land", {"agent": "w1", "effort": "maintenance:fix"})[1]["run"]
    still = wait_for(lambda: [m for m in inbox("overwatch") if m.startswith(f"{run} land agent=w1: still running after")])
    assert "l1 rebased, next tested (since 12:00)" in still[0]
    # And again every STILL_EVERY while it runs.
    wait_for(lambda: len([m for m in inbox("overwatch") if "still running" in m]) >= 2)
    assert last()["doing"].startswith("l1 rebased, next tested")
    release.set()
    runs.wait(5)
    assert any(m.startswith(f"{run} land agent=w1: done") for m in inbox("overwatch"))
    assert not list(runs.STEPS.glob("*"))


def test_a_land_past_its_hard_limit_is_overdue_and_a_failure_but_is_never_killed(served, dirs, held, quick, monkeypatch):  # noqa: F811
    monkeypatch.setattr(runs, "HARD_SECONDS", 0.5)
    release, answer, calls = held
    answer["doing"] = "l1 rebased, next tested (since 12:00)"
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    run = tool(served, token, "land", {"agent": "w1", "effort": "maintenance:fix"})[1]["run"]
    failure = wait_for(lambda: [f for f in bus.call("failures") if f["kind"] == "run-overdue"])[0]
    assert run in failure["text"] and "its last step: l1 rebased, next tested" in failure["text"] and failure["to"] == "overwatch"
    record = last()
    assert record["state"] == "overdue" and record["failure"] == failure["id"]
    assert Effort.open_maintenance("fix").journal(1)[0]["event"] == "land-overdue"
    # Not killed: no timeout on its process, it is still in flight, and the same land is still refused.
    assert answer["timeout"] is None and len(calls) == 1
    error, text = tool(served, token, "land", {"agent": "w1", "effort": "maintenance:fix"})
    assert error and "already running" in text
    # Its result still comes once it finishes.
    release.set()
    runs.wait(5)
    assert any(m.startswith(f"{run} land agent=w1: done (after it was marked overdue as {failure['id']}") for m in inbox("overwatch"))
    assert last()["state"] == "done"


def test_a_run_that_ends_in_time_is_never_called_still_running(served, dirs, held, quick):  # noqa: F811
    release, _, _ = held
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    run = tool(served, token, "land", {"agent": "w1", "effort": "maintenance:fix"})[1]["run"]
    release.set()
    runs.wait(5)
    time.sleep(0.4)
    assert not [m for m in inbox("overwatch") if m.startswith(run) and "still running" in m]


def test_only_land_runs_untimed(served, dirs, held):  # noqa: F811
    release, answer, _ = held
    release.set()
    token = register(("overwatch", "overwatch", "", None))["overwatch"]
    tool(served, token, "status", {})
    assert answer["timeout"] == actions.TIMEOUT


def test_an_overdue_run_is_lost_on_a_server_restart_too(dirs):  # noqa: F811
    register(("overwatch", "overwatch", "", None))
    run = bus.call("run.detach", tool="land", key="agent=w1", to="overwatch", effort="maintenance:fix")
    bus.call("run.overdue", id=run["id"], minutes=30, doing="pushing main")
    runs.restarted()
    assert last()["state"] == "lost"


def test_run_list_shows_each_agent_its_own_runs_and_the_overwatcher_all_with_their_live_step(served, dirs, held):  # noqa: F811
    release, answer, _ = held
    answer["doing"] = "l1 tested, next fast-forwarded (since 12:00)"
    tokens = register(("overwatch", "overwatch", "", None), ("maintainer", "maintainer", "maintenance:fix", "overwatch"))
    run = tool(served, tokens["overwatch"], "land", {"agent": "w1", "effort": "maintenance:fix"})[1]["run"]
    error, listed = tool(served, tokens["overwatch"], "run.list", {"live": True})
    assert not error and [r["id"] for r in listed] == [run], listed
    assert listed[0]["state"] == "running" and listed[0]["step"].startswith("l1 tested, next fast-forwarded") and listed[0]["age"] >= 0
    assert listed[0]["to"] == "overwatch" and listed[0]["tool"] == "land" and listed[0]["key"] == "agent=w1"
    assert tool(served, tokens["maintainer"], "run.list", {})[1] == []
    release.set()
    runs.wait(5)
    assert tool(served, tokens["overwatch"], "run.list", {"live": True})[1] == []
    assert tool(served, tokens["overwatch"], "run.list", {})[1][0]["state"] == "done"
    error, text = tool(served, tokens["maintainer"], "run.list", {"id": run})
    assert error and f"no run {run} of yours" in text
    assert tool(served, tokens["overwatch"], "run.list", {"id": run})[1]["result"].startswith('{"landed"')


def test_run_list_answers_a_small_summary_newest_first_with_many_runs_on_the_bus(dirs):  # noqa: F811
    register(("overwatch", "overwatch", "", None))
    for n in range(runs.KEPT + 10):
        run = bus.call("run.detach", tool="spawn", key="task=" + "word " * 400, to="overwatch", effort="maintenance:fix")
        if n % 7:
            bus.call("run.end", id=run["id"], outcome="done", text="x" * runs.RESULT_CHARS)
    listed = bus.call("run.list")
    assert len(listed) == runs.RECENT and listed[0]["id"] == run["id"]
    assert [int(r["id"][1:]) for r in listed] == sorted((int(r["id"][1:]) for r in listed), reverse=True)
    assert set(listed[0]) == set(runs.SUMMARY) and "result" not in listed[1]
    assert len(json.dumps(listed)) < 8000
    live = bus.call("run.list", live=True)
    assert live and all(r["state"] == "running" for r in live) and len(live) <= runs.RECENT
    record = bus.call("run.list", id=listed[1]["id"])
    assert len(record["result"]) > runs.SUMMARY_CHARS and len(record["key"]) > runs.SUMMARY_CHARS
    with pytest.raises(bus.Refused, match="no run r999"):
        bus.call("run.list", id="r999")


def test_coord_runs_lists_them_for_sean(dirs, capsys):  # noqa: F811
    from coordinator import cli
    register(("overwatch", "overwatch", "", None))
    bus.call("run.detach", tool="land", key="agent=w1", to="overwatch")
    import sys
    argv, sys.argv = sys.argv, ["coord", "runs", "--live"]
    try:
        cli.main()
    finally:
        sys.argv = argv
    assert json.loads(capsys.readouterr().out)[0]["key"] == "agent=w1"


def test_a_command_in_a_run_runs_in_its_own_session_with_its_pid_on_the_run_and_its_files_cleaned_after(dirs, monkeypatch):  # noqa: F811
    register(("overwatch", "overwatch", "", None))
    seen = {}

    def land(caller, **arguments):
        done = runs.process(["/bin/sh", "-c", 'echo \'{"landed": "abc"}\'; echo $$ >&2'], ".", dict(os.environ))
        seen["run"] = runs._local.run
        return runs.result(done, "land failed")

    value = runs.call("land", None, land, {"agent": "w1"})
    runs.wait(5)
    listed = last()
    assert listed["id"] == value["run"] and listed["state"] == "done" and '"landed": "abc"' in listed["result"]
    assert listed["pid"] == seen["run"].pid and listed["files"] == str(seen["run"].base)
    assert not any(seen["run"].file(kind).exists() for kind in runs.FILES)


def test_a_failing_command_in_a_run_is_refused_with_what_it_said(dirs):  # noqa: F811
    register(("overwatch", "overwatch", "", None))
    runs.call("land", None, lambda caller, **a: runs.result(runs.process(["/bin/sh", "-c", "echo no main lock >&2; exit 3"], ".", dict(os.environ)), "land failed"),
              {"agent": "w1"})
    runs.wait(5)
    assert last()["state"] == "refused" and "no main lock" in last()["result"]


def leftover(tmp_path, code=None, out="", err=""):
    """A run's files as a stopped server's command left them."""
    base = tmp_path / "r"
    for kind, text in (("out", out), ("err", err)):
        base.with_name(f"r.{kind}").write_text(text)
    if code is not None:
        base.with_name("r.code").write_text(f"{code}\n")
    return base


def test_a_run_whose_process_outlived_the_server_is_kept_and_its_one_result_given_when_it_ends(dirs, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(runs, "POLL_SECONDS", 0.02)
    register(("overwatch", "overwatch", "", None))
    Effort.open_maintenance("fix")
    sleeper = subprocess.Popen(["sleep", "30"])
    base = leftover(tmp_path)
    try:
        run = bus.call("run.detach", tool="land", key="agent=w1", to="overwatch", effort="maintenance:fix", pid=sleeper.pid, files=str(base))
        runs.restarted()
        assert last()["state"] == "running"
        assert not any("lost" in m for m in inbox("overwatch"))
        # The same land while the adopted one runs is still refused.
        with pytest.raises(bus.Refused, match="already running"):
            runs.call("land", None, lambda caller, **a: None, {"agent": "w1"})
        base.with_name("r.out").write_text('{"landed": "abc"}')
        base.with_name("r.code").write_text("0\n")
    finally:
        sleeper.kill()
        sleeper.wait()
    runs.wait(5)
    told = [m for m in inbox("overwatch") if m.startswith(run["id"])]
    assert len(told) == 1 and "done" in told[0] and '"landed": "abc"' in told[0], told
    assert [e["event"] for e in Effort.open_maintenance("fix").journal(5)].count("land-done") == 1
    assert not base.with_name("r.code").exists()
    # The stopped server's own answer, arriving late, is dropped: one run, one result.
    assert bus.call("run.end", id=run["id"], outcome="refused", text="late") is None
    assert len([m for m in inbox("overwatch") if m.startswith(run["id"])]) == 1


def test_a_run_whose_result_was_written_before_the_server_started_is_given_not_lost(dirs, tmp_path):  # noqa: F811
    register(("overwatch", "overwatch", "", None))
    base = leftover(tmp_path, code=1, err="main moved while the tests ran")
    run = bus.call("run.detach", tool="land", key="agent=w1", to="overwatch", pid=None, files=str(base))
    runs.restarted()
    runs.wait(5)
    told = [m for m in inbox("overwatch") if m.startswith(run["id"])]
    assert len(told) == 1 and "refused" in told[0] and "main moved" in told[0], told


def test_a_run_whose_process_is_gone_without_a_result_is_lost(dirs, tmp_path):  # noqa: F811
    register(("overwatch", "overwatch", "", None))
    gone = subprocess.Popen(["true"])
    gone.wait()
    bus.call("run.detach", tool="land", key="agent=w1", to="overwatch", pid=gone.pid, files=str(leftover(tmp_path)))
    runs.restarted()
    assert last()["state"] == "lost"
