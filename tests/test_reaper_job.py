import fcntl
import threading
import time

import pytest

from coordinator import agents, bus, ending, herdr, jobs, mirror, reaper

HOUR_AGO = "2026-11-01T03:00:00+00:00"
NOW = 1793505600.0  # 2026-11-01T04:00:00+00:00


def record(agent_id, role="repo", seen=HOUR_AGO, **extra):
    return {"id": agent_id, "role": role, "lifecycle": "running", "lifecycle_at": "2026-11-01T02:00:00+00:00", "seen": seen,
            "pane": f"p-{agent_id}", "session": f"s-{agent_id}", **extra}


def pane(agent_id, status="idle", session=None):
    return {"pane_id": f"p-{agent_id}", "agent_status": status, "agent_session": {"value": session or f"s-{agent_id}"}}


def quiet_since(agent_id, at):
    bus.write(["agents", agent_id, "seen"], at)
    bus.write(["agents", agent_id, "lifecycle_at"], at)


def sample(*agent_ids, at="2026-11-01T03:59:30+00:00", busy=()):
    """The Throttle's newest sample: one process tree per agent, two processes for each one in busy."""
    return {"at": at, "agents": [{"pane": f"p-{a}", "procs": 2 if a in busy else 1} for a in agent_ids]}


def view(*panes, ok=True):
    return {"ok": ok, "agents": list(panes)}


def test_only_a_reapable_agent_idle_at_its_prompt_an_hour_is_due():
    agents_ = {a["id"]: a for a in [
        record("idle"), record("done"), record("working"), record("recent", seen="2026-11-01T03:30:00+00:00"),
        record("coord", role="coordinator"), record("maint", role="maintainer"), record("arch", role="architect"),
        record("harn", role="harness"), record("ow", role="overwatch"), record("released", lifecycle="released"),
        record("dialog", dialog={"kind": "question"}), record("other-session"), record("gone"),
    ]}
    herdr_view = view(pane("idle"), pane("done", "done"), pane("working", "working"), pane("recent"), pane("coord"), pane("maint"),
                      pane("arch"), pane("harn"), pane("ow"), pane("released"), pane("dialog"), pane("other-session", session="s-sean"))
    latest = sample(*agents_)
    assert [a["id"] for a in reaper.due(agents_, herdr_view, NOW, latest)] == ["idle", "done"]
    assert reaper.due(agents_, view(pane("idle"), ok=False), NOW, latest) == []
    assert reaper.due(agents_, herdr_view, NOW, latest)[0] == {"id": "idle", "pane": "p-idle", "minutes": 60}


def test_an_idle_agent_still_running_child_processes_is_kept():
    agents_ = {a["id"]: a for a in [record("tests"), record("idle"), record("unsampled")]}
    herdr_view = view(pane("tests"), pane("idle"), pane("unsampled"))
    assert [a["id"] for a in reaper.due(agents_, herdr_view, NOW, sample("tests", "idle", busy=["tests"]))] == ["idle"]
    # With no fresh sample of its process tree, no agent is known to be free of children.
    assert reaper.due(agents_, herdr_view, NOW, sample("tests", "idle", at="2026-11-01T03:50:00+00:00")) == []
    assert reaper.due(agents_, herdr_view, NOW, None) == []


@pytest.mark.parametrize("footer", ["2 background tasks", "1 shell", "1 monitor", "3 bash"])
def test_an_idle_agent_with_background_work_in_its_footer_is_kept(monkeypatch, footer):
    from conftest import register
    register(("api", "repo", "conv", None, "p-api"))
    quiet_since("api", HOUR_AGO)
    bus.write(["throttle", "latest"], sample("api"))
    monkeypatch.setattr(mirror, "view", lambda max_age=None: view(pane("api")))
    monkeypatch.setattr(mirror, "refresh", lambda: view(pane("api")))
    monkeypatch.setattr(time, "time", lambda: NOW)
    monkeypatch.setattr(herdr, "visible", lambda p: f"> done\n──────────\n  ⏵⏵ auto mode · {footer} · ctrl+t to hide")
    monkeypatch.setattr(ending, "exit_session", lambda *a: pytest.fail("an agent with background work must not be reaped"))
    result = reaper.step()
    assert result["reaped"] == [] and result["kept"]["api"].startswith("background work") and bus.call("agent.get", id="api")["lifecycle"] == "running"


def test_a_pass_reaps_through_the_one_end_op_and_records_why(monkeypatch):
    from conftest import register
    register(("api", "repo", "conv", None, "p-api"), ("coord-conv", "coordinator", "conv", None, "p-coord-conv"))
    for agent_id in ("api", "coord-conv"):
        quiet_since(agent_id, HOUR_AGO)
    live = {"p-api": pane("api"), "p-coord-conv": pane("coord-conv")}
    bus.write(["throttle", "latest"], sample("api", "coord-conv"))
    monkeypatch.setattr(herdr, "visible", lambda p: "> done\n──────────\n  ⏵⏵ auto mode on")
    monkeypatch.setattr(mirror, "view", lambda max_age=None: view(*live.values()))
    monkeypatch.setattr(mirror, "refresh", lambda: view(*live.values()))
    monkeypatch.setattr(time, "time", lambda: NOW)
    ended = []
    monkeypatch.setattr(ending, "exit_session", lambda pane_, *a: ended.append(pane_) or live.pop(pane_) and "exited")
    assert reaper.step() == {"reaped": ["api"]} and ended == ["p-api"]
    rec = bus.call("agent.get", id="api")
    assert rec["lifecycle"] == "reaped" and rec["history"][-1]["why"] == "idle at its prompt for 60 minutes"
    assert bus.call("agent.get", id="coord-conv")["lifecycle"] == "running"
    assert reaper.step() == {"reaped": []}


def test_an_agent_busy_again_by_the_fresh_check_is_left_alone(monkeypatch):
    from conftest import register
    register(("api", "repo", "conv", None, "p-api"))
    quiet_since("api", HOUR_AGO)
    bus.write(["throttle", "latest"], sample("api"))
    monkeypatch.setattr(mirror, "view", lambda max_age=None: view(pane("api")))
    monkeypatch.setattr(mirror, "refresh", lambda: view(pane("api", "working")))
    monkeypatch.setattr(time, "time", lambda: NOW)
    monkeypatch.setattr(ending, "exit_session", lambda *a: pytest.fail("a working agent must not be reaped"))
    assert reaper.step() == {"reaped": []} and bus.call("agent.get", id="api")["lifecycle"] == "running"


def test_the_server_reaper_never_acts_while_the_launch_agents_holds_its_lock(monkeypatch):
    monkeypatch.setattr(mirror, "view", lambda max_age=None: pytest.fail("a held lock means no pass at all"))
    with reaper.exclusive() as mine:
        assert mine, "with no LaunchAgent state there is no Reaper to wait for"
    assert not reaper.LAUNCHAGENT_LOCK.exists(), "the server's Reaper never creates the LaunchAgent's state"
    reaper.LAUNCHAGENT_LOCK.parent.mkdir(parents=True)
    held = reaper.LAUNCHAGENT_LOCK.open("a+")
    fcntl.flock(held, fcntl.LOCK_EX)
    monkeypatch.setattr(reaper, "CLAIM_SECONDS", 0.05)
    try:
        assert reaper.step() == {"skipped": "the LaunchAgent's Reaper holds its lock"}
        job = next(j for j in jobs.registry() if j.name == "reaper")
        thread = threading.Thread(target=jobs.run, args=(jobs.Job("reaper", 0, lambda: None, job.claim, job.waiting), 1), daemon=True)
        thread.start()
        time.sleep(0.2)
        assert jobs.runs()["reaper"]["state"] == "waiting" and "LaunchAgent's Reaper is running" in jobs.runs()["reaper"]["why"]
    finally:
        held.close()
    thread.join(2)
    assert not thread.is_alive() and jobs.runs()["reaper"]["state"] == "running" and jobs.runs()["reaper"]["ok"] is True


def test_ending_a_session_records_the_move_only_once_it_is_gone(monkeypatch):
    from conftest import register
    register(("api", "repo", "conv", None, "p-api"), ("web", "repo", "conv", None, "p-web"))
    monkeypatch.setattr(ending, "exit_session", lambda *a: "exited")
    assert ending.end("p-api", "api", "stopped", "Sean stopped it") == "exited"
    states = [h["state"] for h in bus.call("agent.get", id="api")["history"]]
    assert states[-2:] == ["stopping", "stopped"]
    monkeypatch.setattr(ending, "exit_session", lambda *a: (_ for _ in ()).throw(agents.AgentError("still there")))
    with pytest.raises(agents.AgentError):
        ending.end("p-web", "web", "retired", "landed")
    # Retiring passes through stopping, but a Session that will not leave never gets its end recorded.
    assert bus.call("agent.get", id="web")["lifecycle"] == "stopping"


def test_a_session_that_ignores_exit_gets_sigterm(monkeypatch):
    alive = {"pid": True}
    typed, signalled = [], []
    monkeypatch.setattr(ending.herdr, "prompt", lambda pane, text: typed.append((pane, text)))
    monkeypatch.setattr(ending, "_running", lambda pane, pid: alive["pid"])
    monkeypatch.setattr(ending, "signal_pid", lambda pid, sig: signalled.append(pid) or alive.update(pid=False))
    monkeypatch.setattr(ending.time, "sleep", lambda s: None)
    assert ending.exit_session("p-api", 42, False, 0) == "terminated"
    assert typed == [("p-api", "/exit")] and signalled == [42]
    alive["pid"] = False
    assert ending.exit_session("p-api", 42, False, 0) == "absent"
