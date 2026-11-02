import pytest

from conftest import add
from coordinator.herdr import AgentState, Pane
from coordinator.model import SessionKind, SessionState


WORKTREE = None


def pane(pid, cs, state=AgentState.IDLE, title="t", cwd=None):
    return Pane(pid, "w1", cwd or WORKTREE, title, cs, state)


@pytest.fixture(autouse=True)
def worktree(system):
    global WORKTREE
    path = system.config.current().development_path / "worktrees" / "lane" / "acme" / "api"
    path.mkdir(parents=True)
    WORKTREE = str(path)


def test_only_a_claude_in_a_worktree_is_recorded_and_others_are_dropped(system, tmp_path):
    add(system, "outside", kind=SessionKind.USER, cwd=str(tmp_path))
    system.tracker.sync([pane("w1:p1", "home-claude", cwd=str(tmp_path)), pane("w1:p2", "lane-claude")])
    assert system.bus.find(id="home-claude") is None and system.bus.find(id="outside") is None
    assert system.bus.session("lane-claude").kind is SessionKind.USER


def test_panes_become_sessions_and_agents_are_matched_by_their_claude_session(system):
    add(system, "aaaa-1111")
    system.tracker.sync([pane("w1:p1", "aaaa-1111", AgentState.WORKING), pane("w1:p2", "bbbbbbbb-2", title="my work"), Pane("w1:p3")])
    assert system.bus.session("aaaa-1111").state is SessionState.WORKING
    user = system.bus.session("bbbbbbbb-2")
    assert (user.kind, user.key, user.title, user.pane, user.is_wired) == (SessionKind.USER, "my-work", "my work", "w1:p2", False)


def test_a_session_gone_from_herdr_ends_and_returns_when_resumed(system):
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
    herdr.panes_now = [pane("w1:p2", "cccccccc-3")]
    system.tracker.run(stop=lambda: True)
    assert system.bus.session("cccccccc-3").pane == "w1:p2"
