from conftest import add
from coordinator.herdr import AgentState, Pane
from coordinator.model import SessionState


def pane(pid, cs, state=AgentState.IDLE, cwd="/somewhere"):
    return Pane(pid, "w1", cwd, "t", cs, state)


def test_a_claude_the_server_did_not_start_is_never_recorded(system):
    worktree = system.config.current().development_path / "worktrees" / "lane" / "acme" / "api"
    system.tracker.sync([pane("w1:p1", "not-ours", cwd=str(worktree)), pane("w1:p2", "elsewhere")])
    assert system.bus.sessions() == []


def test_agents_are_matched_by_their_claude_session(system):
    add(system, "aaaa-1111")
    system.tracker.sync([pane("w1:p1", "aaaa-1111", AgentState.WORKING), pane("w1:p2", "bbbbbbbb-2"), Pane("w1:p3")])
    rec = system.bus.session("aaaa-1111")
    assert (rec.state, rec.pane) == (SessionState.WORKING, "w1:p1")
    assert [s.id for s in system.bus.sessions()] == ["aaaa-1111"]


def test_an_agent_gone_from_herdr_ends_and_returns_when_resumed(system):
    add(system, "bbbbbbbb-2")
    system.tracker.sync([pane("w1:p2", "bbbbbbbb-2")])
    system.tracker.sync([])
    assert system.bus.session("bbbbbbbb-2").state is SessionState.GONE
    system.tracker.sync([pane("w1:p9", "bbbbbbbb-2")])
    rec = system.bus.session("bbbbbbbb-2")
    assert rec.is_live and rec.pane == "w1:p9"


def test_a_just_started_agent_is_not_ended_before_herdr_sees_it(system):
    add(system, "c")
    system.tracker.sync([])
    assert system.bus.session("c").is_live


def test_an_agent_whose_tab_is_open_but_shows_no_claude_is_never_gone(system):
    add(system, "c", pane="w1:p5", started="2020-01-01T00:00:00+00:00")
    system.tracker.sync([Pane("w1:p5")])
    assert system.bus.session("c").is_live and system.bus.session("c").state is SessionState.STARTING
    system.tracker.sync([])
    assert system.bus.session("c").state is SessionState.GONE


def test_run_hands_herdrs_panes_to_sync(system, herdr):
    add(system, "cccccccc-3")
    herdr.panes_now = [pane("w1:p2", "cccccccc-3")]
    system.tracker.run(stop=lambda: True)
    assert system.bus.session("cccccccc-3").pane == "w1:p2"
