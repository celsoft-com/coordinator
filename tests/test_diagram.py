import pytest

from coordinator import architect, architect_queue, bus, busserver, committer, identity, routing, web
from coordinator.effort import ARCHITECT_AGENT, Effort
from test_architect_agent import git
from test_architect_page import architect_page
from test_architect_queue import architect_left, architect_runs, started  # noqa: F401
from test_core import dirs  # noqa: F401
from test_harness import page  # noqa: F401
from test_routing import team

COMMITS = ["abc1234 fix: a Wake-Up is typed again", "def5678 docs: Rollout Plan"]


def land(files):
    return bus.call("publish", type="files", files=files, commits=COMMITS)


def test_the_bus_is_one_entry_in_the_file_rules():
    entries = [roles for pattern, roles in routing.FILE_RULES if pattern == routing.BUS_FILES]
    assert entries == [("overwatch", "coordinator", "architect")]
    for f in ("src/coordinator/bus.py", "src/coordinator/busserver.py", "src/coordinator/routing.py", "src/coordinator/jobs.py",
              "src/coordinator/repair.py", "src/coordinator/wake.py", ".mcp.json"):
        assert routing.bus_files([f]) == [f], f
        assert routing.files_for("architect", [f]) == [f] and routing.files_for("overwatch", [f]) == [f], f
    assert routing.bus_files(["src/coordinator/cli.py", "src/coordinator/web.py", "DESIGN.md", "tests/test_bus.py"]) == []
    # Every module that registers bus ops is on the list.
    for name, (fn, _) in {**bus.OPS, **bus.SERVER_OPS}.items():
        assert routing.bus_files([fn.__module__.replace(".", "/").join(["src/", ".py"])]), name


def test_a_landed_bus_change_records_debt_and_sends_no_message_to_a_running_architect():
    team()
    identity.launch(ARCHITECT_AGENT, "architect", "architect:", "overwatch")
    identity.claim(ARCHITECT_AGENT, "s-arch")
    told = land(["src/coordinator/wake.py", "src/coordinator/cli.py", "rollouts/x.md"])
    # A meeting with Sean is never told: the debt is Architect Queue work by itself (DESIGN.md gap 14).
    assert sorted(told["to"]) == ["coord-conv", "overwatch"] and bus.call("inbox", id=ARCHITECT_AGENT) == []
    assert "Restart your Watcher" in bus.call("inbox", id="overwatch")[0]["text"]
    [debt] = bus.call("diagram.debt")
    assert debt["id"] == "d1" and debt["commits"] == COMMITS and debt["files"] == ["src/coordinator/wake.py"]
    assert [i["debts"] for i in bus.call("architect.queue")["waiting"]] == [["d1"]]


def test_a_landing_with_no_bus_change_owes_nothing():
    team()
    identity.launch(ARCHITECT_AGENT, "architect", "architect:", "overwatch")
    assert ARCHITECT_AGENT not in land(["src/coordinator/cli.py", "tests/test_bus.py"])["to"]
    assert bus.call("diagram.debt") == []


def test_when_the_architect_is_not_running_the_debt_waits_in_the_queue():
    team()
    land(["src/coordinator/bus.py"])
    identity.launch(ARCHITECT_AGENT, "architect", "architect:", "overwatch")
    identity.claim(ARCHITECT_AGENT, "s-arch")
    bus.call("agent.state", id=ARCHITECT_AGENT, to="stopping", why="stopped on request")
    bus.call("agent.state", id=ARCHITECT_AGENT, to="stopped", why="stopped on request")
    land(["src/coordinator/routing.py"])
    assert bus.call("inbox", id=ARCHITECT_AGENT) == []
    assert [d["id"] for d in bus.call("diagram.debt")] == ["d1", "d2"]
    assert [i["debts"] for i in bus.call("architect.queue")["waiting"]] == [["d1", "d2"]]


def test_the_architect_confirms_a_landing_needs_no_diagram_change():
    team()
    token = identity.launch(ARCHITECT_AGENT, "architect", "architect:", "overwatch")["token"]
    land(["src/coordinator/bus.py"])
    land(["src/coordinator/wake.py"])
    with pytest.raises(bus.Refused, match="only the Architect or the Overwatcher"):
        bus.call("diagram.clear", id="d1", note="x", auth=(identity.launch("conv-x", "repo", "conv", "coord-conv")["token"], None))
    assert bus.call("diagram.clear", id="d1", note="internal refactor, no new path", auth=(token, None)) == {"cleared": ["d1"]}
    with pytest.raises(bus.Refused, match="no open diagram debt d1"):
        bus.call("diagram.clear", id="d1", note="again", auth=(token, None))
    assert [d["id"] for d in bus.call("diagram.debt")] == ["d2"]
    cleared = next(d for d in bus.read(["diagram_debt"]) if d["id"] == "d1")
    assert cleared["by"] == ARCHITECT_AGENT and cleared["note"] == "internal refactor, no new path"
    assert "diagram.clear" in busserver.TOOLS and "diagram.debt" in busserver.TOOLS


@pytest.fixture
def clock(monkeypatch):
    """Bus time that moves a minute at every stamp, so what landed before a run began and what landed during it differ."""
    from datetime import datetime, timedelta, timezone
    from coordinator import effort
    ticks = iter(range(10_000))
    base = datetime(2026, 11, 1, 12, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(effort, "now", lambda: (base + timedelta(minutes=next(ticks))).isoformat(timespec="seconds"))


@pytest.fixture
def design(tmp_path, dirs, monkeypatch):  # noqa: F811
    git(tmp_path, "init", "-q", "-b", "main")
    git(tmp_path, "config", "user.email", "a@b")
    git(tmp_path, "config", "user.name", "a")
    (tmp_path / "DESIGN.md").write_text("# Design\n")
    git(tmp_path, "add", "DESIGN.md")
    git(tmp_path, "commit", "-q", "-m", "base")
    monkeypatch.setattr(committer, "ROOT", tmp_path)
    return tmp_path / "DESIGN.md"


def test_a_debt_runs_save_clears_only_its_own_debt_and_a_bus_file_landed_mid_run_stays_open(design, clock, started):  # noqa: F811
    team()
    land(["src/coordinator/bus.py"])
    land(["src/coordinator/jobs.py"])
    assert architect_queue.step()["debts"] == ["d1", "d2"]
    # A bus file lands while the run works: its debt was never in front of this Architect.
    land(["src/coordinator/wake.py"])
    design.write_text("# Design\n\nBuilt.\n")
    result = architect.save("diagram shows the bus and jobs")
    assert result["debt_cleared"] == ["d1", "d2"]
    assert [d["id"] for d in bus.call("diagram.debt")] == ["d3"]
    # Once the run ends, the debt it left waits for a run of its own, and the run raises no debt-open Failure.
    architect_left()
    assert bus.call("failures") == []
    assert architect_queue.step()["debts"] == ["d3"]


def test_a_meetings_save_clears_debt_recorded_before_it_began_and_leaves_later_debt(design, clock):
    team()
    land(["src/coordinator/bus.py"])
    architect_runs()
    land(["src/coordinator/routing.py"])
    design.write_text("# Design\n\nBuilt.\n")
    assert architect.save("meeting edits")["debt_cleared"] == ["d1"]
    [left] = bus.call("diagram.debt")
    assert left["id"] == "d2" and [i["debts"] for i in bus.call("architect.queue")["waiting"]] == [["d2"]]


def test_a_save_with_no_architect_ever_started_clears_nothing(design, clock):
    team()
    land(["src/coordinator/bus.py"])
    design.write_text("# Design\n\nBuilt.\n")
    assert architect.save("orphaned edits")["debt_cleared"] == []
    assert [d["id"] for d in bus.call("diagram.debt")] == ["d1"]


def test_the_architect_page_shows_the_diagram_behind_naming_the_landing(page):  # noqa: F811
    assert architect_page()["diagram_debt"] == []
    land(["src/coordinator/busserver.py"])
    e = architect_page()
    html = web._effort_view(e, "csrf")
    assert "Diagram behind (1)" in html and "abc1234 fix: a Wake-Up is typed again" in html
    # Debt is page state, never part of the chip.
    assert web.reported(e) is None
    assert all(not x["diagram_debt"] for x in web.overview() if x["kind"] != "architect")
    bus.call("diagram.clear", id="d1", note="saved")
    assert "Diagram behind" not in web._effort_view(architect_page(), "csrf")
    assert Effort.architect().roster == {}


def test_the_architect_brief_states_when_to_redraw():
    from coordinator.effort import ROOT
    brief = (ROOT / "roles" / "architect.md").read_text()
    rule = next(line for line in brief.splitlines() if "The bus diagram matches what landed" in line)
    for words in ("marked not built; that is optional", "After a bus change lands it is required", "Mermaid diagram",
                  "architect save", "mcp__bus__diagram_clear", "mcp__bus__diagram_debt"):
        assert words in rule, words
    assert "—" not in brief and "–" not in brief
