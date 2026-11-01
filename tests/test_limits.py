import json

import pytest

from coordinator import bus, ending, herdr, limits, system
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401


def agent(name, role, rss, effort=None, plan=None, session=None, pane=None, pid=1):
    return {"name": name, "role": role, "rss_mb": rss, "effort": effort, "plan": plan, "session": session or f"s-{name}",
            "pane": pane or f"p-{name}", "pid": pid, "procs": 2, "children": [{"comm": "node", "rss_mb": rss / 2}]}


@pytest.fixture
def mac(dirs, tmp_path, monkeypatch):  # noqa: F811
    monkeypatch.setattr(limits, "STATE", tmp_path / "throttle")
    monkeypatch.setattr(limits, "HOOKS", tmp_path / "hooks")
    (tmp_path / "hooks").mkdir()
    for slug, sean_at in (("old", 100), ("recent", 900), ("due", 50)):
        Effort.create(slug, "default")
        (tmp_path / "hooks" / f"s-{slug}-coord.attention.json").write_text(json.dumps({"sean": sean_at}))
    Effort("due").update_settings(deadline="2026-11-02")
    (tmp_path / "hooks" / "s-planner.attention.json").write_text(json.dumps({"sean": 500}))
    return tmp_path


MAC = {"memory_mb": 8192, "cores": 8, "disk_total_mb": 200 * 1024, "disk_free_mb": 100 * 1024, "free_percent": 60, "load": [2.0, 2.0, 2.0]}
DRY = {"hard.dry_run": True}


def sample(pressure="critical", swap_mb=0.0, **machine):
    return {"at": "2026-10-31T06:30:00+00:00", "machine": {**MAC, "pressure": pressure, "swap_used_mb": swap_mb, **machine}, "agents": [
        agent("overwatcher", "overwatch", 3000),
        agent("maintainer", "maintainer", 400, effort="overwatch"),
        agent("recent-coord", "coordinator", 300, effort="recent", session="s-recent-coord"),
        agent("old-coord", "coordinator", 300, effort="old", session="s-old-coord"),
        agent("due-coord", "coordinator", 300, effort="due", session="s-due-coord"),
        agent("planner", "planner", 300, plan="idea", session="s-planner"),
        agent("recent-api", "dev", 900, effort="recent"),
        agent("old-api", "dev", 500, effort="old"),
        agent("due-api", "dev", 2000, effort="due"),
        agent("old-review", "security", 200, effort="old"),
        agent("seans-own", "sean", 5000),
    ]}


def test_levels_follow_pressure_or_any_limit_resolved_against_this_macs_resources(mac):
    rules = limits.load()
    m = lambda **kw: {**MAC, "pressure": "normal", "swap_used_mb": 0, **kw}
    assert limits.level(m(), rules) == ("ok", [])
    assert limits.level(m(pressure="warn"), rules)[0] == "soft"
    assert limits.level(m(free_percent=15), rules) == ("soft", ["available memory is 1.2 GB (limit 1.2 GB)"])
    assert limits.level(m(swap_used_mb=6 * 1024), rules) == ("hard", ["swap in use is 6.0 GB (limit 6.0 GB)"])
    assert limits.level(m(free_percent=4), rules)[0] == "hard"
    assert limits.level(m(disk_free_mb=19 * 1024), rules) == ("soft", ["free disk is 19.0 GB (limit 20.0 GB)"])
    assert rules["hard"]["dry_run"] is False


def test_a_limit_is_a_percentage_a_fixed_amount_or_both_and_the_stricter_wins(mac):
    def resolved(section, metric, **rule):
        return limits.thresholds(limits.load({f"{section}.{metric}": rule}), MAC)[section][metric]

    assert resolved("soft", "available", pct=15) == 1.2
    assert resolved("soft", "available", gb=1) == 1.0
    assert resolved("soft", "available", pct=10, gb=1) == 1.0
    assert resolved("soft", "available", pct=20, gb=1) == 1.6
    assert resolved("hard", "swap", pct=75, gb=4) == 4.0
    assert resolved("soft", "load", pct=100) == 8.0
    assert resolved("soft", "load", pct=100, load=6) == 6.0
    assert limits.level({**MAC, "pressure": "normal", "load": [7.0]}, limits.load({"soft.load": {"pct": 75}})) == ("soft", ["load is 7.0 (limit 6.0)"])


def test_the_hard_limit_order_is_culprit_children_leads_maintainer_overwatcher_last(mac):
    names = [a["name"] for a in limits.order(sample())]
    assert names == [
        "due-api",
        "old-api", "old-review", "recent-api",
        "old-coord", "planner", "recent-coord", "due-coord",
        "maintainer",
        "overwatcher",
    ]
    assert "seans-own" not in names


def test_a_dry_run_writes_one_incident_per_episode_and_exits_nothing(mac, monkeypatch):
    monkeypatch.setattr(ending, "exit_session", lambda *a: pytest.fail("a dry run must not exit anything"))
    first = limits.enforce(sample(), limits.load(DRY))
    assert first["dry_run"] and first["would_exit"][0].startswith("due-api (dev in due) using 2.0 GB")
    limits.enforce(sample(), limits.load(DRY))
    incidents = list((mac / "throttle" / "incidents").glob("*.md"))
    assert len(incidents) == 1 and "Dry run: nothing was exited" in incidents[0].read_text() and "1. due-api" in incidents[0].read_text()
    assert limits.enforce(sample("normal"), limits.load(DRY))["level"] == "ok" and not (mac / "throttle" / "episode.json").exists()
    assert "Back under the Hard Limit" in incidents[0].read_text()


def test_acting_exits_one_agent_per_sample_tells_its_parent_and_holds_its_effort(mac, monkeypatch):
    from conftest import inbox, register
    from coordinator import bus

    register(("overwatch", "overwatch", "", None, "p-overwatcher"), ("coord-due", "coordinator", "due", "overwatch"),
             ("due-api", "repo", "due", "coord-due", "p-due-api"), ("coord-old", "coordinator", "old", "overwatch", "p-old-coord"))
    exited = []
    # Every exit goes through the one way to end a Session, Escape first so a busy turn is cut off.
    monkeypatch.setattr(ending, "exit_session", lambda pane, pid, interrupt, seconds: exited.append(pane.removeprefix("p-")) or interrupt and "exited")
    restarted = []
    monkeypatch.setattr(limits, "restart_overwatcher", lambda pane, path: restarted.append(pane))
    rules = limits.load()
    result = limits.enforce(sample(), rules)
    assert exited == ["due-api"] and result["told"] == "coord-due"
    agent_record = bus.call("agent.get", id="due-api")
    assert agent_record["lifecycle"] == "throttled" and "the Throttle exited it at the Hard Limit" in agent_record["history"][-1]["why"]
    assert "Incident report" in inbox("coord-due")[-1] and bus.call("failures")[0]["kind"] == "throttled"
    assert Effort("due").settings["hold"]["reason"].startswith("the Throttle exited agents")
    coord_only = {**sample(), "agents": [agent("old-coord", "coordinator", 300, effort="old", session="s-old-coord"), agent("overwatcher", "overwatch", 3000)]}
    assert limits.enforce(coord_only, rules)["told"] == "overwatch" and exited[-1] == "old-coord"
    limits.enforce({**sample(), "agents": [agent("overwatcher", "overwatch", 3000)]}, rules)
    assert exited[-1] == "overwatcher" and bus.call("agent.get", id="overwatch")["lifecycle"] == "throttled"
    limits.enforce(sample("normal"), rules)
    events = limits.events_since(0)
    assert restarted == ["p-overwatcher"] and events[-1]["event"] == "incident" and "Back under the Hard Limit" in (mac / "throttle" / "incidents").joinpath(events[-1]["report"].rsplit("/", 1)[1]).read_text()


def test_a_planners_sessions_are_marked_when_sean_writes(tmp_path, monkeypatch):
    from coordinator import hook

    monkeypatch.setattr(hook, "HOOKS", tmp_path)
    assert hook.handle("planner", None, {"hook_event_name": "UserPromptSubmit", "prompt": "Let's talk", "session_id": "s1"}) is None
    assert "sean" in hook.attention("s1")
    hook.handle("planner", None, {"hook_event_name": "UserPromptSubmit", "prompt": "OW>PLAN: q1: yes", "session_id": "s2"})
    assert "sean" not in hook.attention("s2")


def test_soft_and_hard_events_reach_the_overwatcher_once_and_starts_are_refused(mac, monkeypatch):
    from coordinator import watch

    own = Effort("overwatch", mac / "ow")
    own.dir.mkdir()
    assert watch.throttle_lines(own) == []
    calls = []
    monkeypatch.setattr(herdr, "call", lambda *a: calls.append(a) or {})
    with pytest.raises(herdr.StartRefused, match="no sample"):
        herdr.start_agent("x", "p1", "claude", [])
    dry = limits.load(DRY)
    limits.enforce(sample("normal"), dry)
    assert herdr.start_agent("x", "p1", "claude", []) == {} and len(calls) == 1
    assert watch.throttle_lines(own) == []
    for _ in range(3):
        limits.enforce(sample("warn"), dry)
    soft = watch.throttle_lines(own)
    assert len(soft) == 1 and soft[0].startswith("throttle=soft") and "pause lower-priority work" in soft[0]
    with pytest.raises(herdr.StartRefused, match="soft memory limit"):
        herdr.start_agent("x", "p1", "claude", [])
    assert herdr.start_agent("overwatch", "p1", "claude", [], force=True) == {}
    limits.enforce(sample(), dry)
    limits.enforce(sample(), dry)
    hard = watch.throttle_lines(own)
    assert len(hard) == 1 and hard[0].startswith("throttle=hard") and "Dry run: it would exit due-api" in hard[0]
    limits.enforce(sample("normal"), dry)
    after = watch.throttle_lines(own)
    assert [line.split()[0] for line in after] == ["throttle=ok", "throttle=incident"] and watch.throttle_lines(own) == []
    assert herdr.start_agent("x", "p1", "claude", []) == {}


def test_priorities_rank_work_most_important_first(mac):
    assert limits.ranked(sample()["agents"]) == [
        {"kind": "effort", "slug": "due", "deadline": True},
        {"kind": "effort", "slug": "recent", "deadline": False},
        {"kind": "plan", "slug": "idea", "deadline": False},
        {"kind": "effort", "slug": "old", "deadline": False},
    ]


def test_a_recorder_outside_the_server_writes_a_level_the_server_reads(tmp_path, monkeypatch):
    # A recorder from `coord throttle start` is its own process; its level must reach the bus the server holds, or every start is refused as stale.
    import subprocess
    import sys
    import threading

    from coordinator import busserver
    holder = bus.Local(tmp_path / "bus" / "state.json", seed=False)
    holder.hold()
    monkeypatch.setattr(bus, "_bus", holder)
    server = busserver.make(0)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        bus.publish(server.server_address[1])
        code = ("from coordinator import bus, limits\n"
                "assert isinstance(bus.get().route(), bus.Remote), bus.get().route()\n"
                "limits.track({}, 'soft', ['swap 9.0 GB'], [], True)\n")
        done = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
        assert done.returncode == 0, done.stderr
        level = limits.current()
        assert level["level"] == "soft" and level["why"] == ["swap 9.0 GB"] and not level.get("stale")
        assert limits.refusal(wait=0).startswith("the soft memory limit is reached")
    finally:
        server.shutdown()
