import pytest

from coordinator import architect, bus, busserver, committer, identity, routing, web
from coordinator.effort import ARCHITECT_AGENT, Effort
from test_architect_agent import git
from test_architect_page import architect_page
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


def test_architect_save_clears_every_open_debt(tmp_path, dirs, monkeypatch):  # noqa: F811
    git(tmp_path, "init", "-q", "-b", "main")
    git(tmp_path, "config", "user.email", "a@b")
    git(tmp_path, "config", "user.name", "a")
    (tmp_path / "DESIGN.md").write_text("# Design\n")
    git(tmp_path, "add", "DESIGN.md")
    git(tmp_path, "commit", "-q", "-m", "base")
    land(["src/coordinator/bus.py"])
    land(["src/coordinator/jobs.py"])
    (tmp_path / "DESIGN.md").write_text("# Design\n\nBuilt.\n")
    monkeypatch.setattr(committer, "ROOT", tmp_path)
    result = architect.save("diagram shows the waker")
    assert result["debt_cleared"] == ["d1", "d2"] and bus.call("diagram.debt") == []


def test_the_architect_page_shows_the_diagram_behind_naming_the_landing(page):  # noqa: F811
    assert architect_page()["diagram_debt"] == []
    land(["src/coordinator/busserver.py"])
    e = architect_page()
    html = web._effort_view(e, "csrf")
    assert "Diagram behind (1)" in html and "abc1234 fix: a Wake-Up is typed again" in html
    # Debt is page state, never part of the chip.
    assert web.reported(e) is None
    assert all(not x["diagram_debt"] for x in web.overview() if x["kind"] != "architect")
    bus.call("diagram.clear", note="saved")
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
