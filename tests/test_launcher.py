import json
import uuid

import pytest

from conftest import add, clone
from coordinator.model import SEAN, SessionKind, SessionState
from coordinator.system import Refused


def argv(system, name):
    return json.loads((system.launcher.state / "agents" / name / "launch.json").read_text())


def test_an_agent_starts_in_its_starters_repo_under_its_starter(system, tmp_path):
    add(system, "a", cwd=str(tmp_path), repo="acme/api")
    sid = system.launcher.start("free", "look", "look around", parent="a")
    rec = system.bus.session(sid)
    assert uuid.UUID(sid) and rec.key == "look"
    worktree = str(tmp_path / "Development" / "worktrees" / "look" / "acme" / "api")
    assert (rec.parent, rec.task, rec.cwd, rec.repo, rec.kind) == ("a", "look around", worktree, "acme/api", SessionKind.AGENT)
    with pytest.raises(Refused, match="unknown Agent Type"):
        system.launcher.start("boss", "x", "x", parent="a")


def test_only_real_clones_are_repos_and_sean_must_name_one(system, tmp_path, monkeypatch):
    assert system.catalogs.repo_list() == ["acme/api"]
    name = system.launcher.start("free", "k", "x", parent=SEAN, repo="acme/api")
    assert system.bus.session(name).cwd == str(tmp_path / "Development" / "worktrees" / "k" / "acme" / "api")
    for bad in ("acme/notes", "acme/wt", "../etc"):
        with pytest.raises(Refused, match="no repo"):
            system.launcher.start("free", "k", "x", parent=SEAN, repo=bad)
    with pytest.raises(Refused, match="name the repo"):
        system.launcher.start("free", "k", "x", parent=SEAN)
    monkeypatch.setenv("HOME", str(tmp_path))
    system.config.change({"development_root": "~/Development"})
    assert system.catalogs.repo_list() == ["acme/api"]


def test_repos_are_listed_in_case_insensitive_order(system, tmp_path):
    for repo in ("Zeta/b", "alpha/a"):
        (tmp_path / "Development" / "repos" / repo / ".git").mkdir(parents=True)
    system.catalogs.repos._cache = None
    assert system.catalogs.repo_list() == ["acme/api", "alpha/a", "Zeta/b"]


def test_a_launch_runs_in_a_worktree_of_its_repo_named_by_its_key(system, herdr, tmp_path):
    system.launcher.launches = True
    name = system.launcher.start("free", "web/login", "x", parent=SEAN, repo="acme/api")
    dev = tmp_path / "Development"
    assert herdr.launched == [(str(dev / "repos" / "acme" / "api"), "acme/api", "web/login", str(dev / "worktrees" / "web" / "login" / "acme" / "api"),
                               argv(system, name))]
    assert system.bus.session(name).pane == "w1:p11"


def test_a_new_agent_gets_the_catalog_in_its_prompt(system, tmp_path):
    add(system, "a", cwd=str(tmp_path), repo="acme/api")
    name = system.launcher.start("free", "k", "x", parent="a")
    prompt = (system.launcher.state / "agents" / name / "prompt.md").read_text()
    assert "The bus catalog." in prompt and "- free:" in prompt and "Repos an agent can start in: acme/api." in prompt
    assert system.bus.session(name).catalog_seen == system.bus.catalog_version()


def test_seans_agents_and_wired_sessions_get_remote_control_by_his_setting(system, tmp_path):
    add(system, "a", cwd=str(tmp_path), repo="acme/api")
    mine = system.launcher.start("free", "mine", "x", parent=SEAN, repo="acme/api")
    theirs = system.launcher.start("free", "theirs", "x", parent="a")
    assert argv(system, mine)[argv(system, mine).index("--remote-control") + 1] == "mine"
    assert "--remote-control" not in argv(system, theirs)
    launch = system.launcher.wire_here("free", "planning", "w1:p1", "w1", str(tmp_path))
    assert launch.argv[launch.argv.index("--remote-control") + 1] == "planning"
    assert system.bus.find(key="planning").is_wired
    system.config.change({"remote_control_for_sean": False})
    assert "--remote-control" not in argv(system, system.launcher.start("free", "later", "x", parent=SEAN, repo="acme/api"))


def test_only_live_agents_are_stopped(system, herdr):
    add(system, "u", kind=SessionKind.USER)
    add(system, "a")
    with pytest.raises(Refused, match="User Session"):
        system.launcher.stop("u")
    system.launcher.stop("a")
    assert system.bus.session("a").state is SessionState.STOPPED and system.bus.session("a").ended
    with pytest.raises(Refused, match="ended"):
        system.launcher.stop("a")
    with pytest.raises(Refused, match="no Session"):
        system.launcher.stop("nobody")


def test_a_key_may_repeat_across_repos_but_not_within_one(system, tmp_path):
    clone(tmp_path / "Development" / "repos" / "acme" / "web")
    system.catalogs.repos._cache = None
    first = system.launcher.start("free", "web/login", "x", parent=SEAN, repo="acme/api")
    system.launcher.start("free", "web/login", "x", parent=SEAN, repo="acme/web")
    with pytest.raises(Refused, match="web/login is already working in acme/api"):
        system.launcher.start("free", "web/login", "x", parent=SEAN, repo="acme/api")
    system.launcher.stop(first)
    system.launcher.start("free", "web/login", "x", parent=SEAN, repo="acme/api")


@pytest.mark.parametrize("key", ["a..b", "has space", "-x", "x.lock", "x/", "a//b", ""])
def test_a_key_must_be_a_git_branch_name(system, key):
    with pytest.raises(Refused, match="git branch name"):
        system.launcher.start("free", key, "x", parent=SEAN, repo="acme/api")


def test_claudes_name_is_the_key_and_its_session_id_is_the_uuid(system, herdr, tmp_path):
    system.launcher.launches = True
    sid = system.launcher.start("free", "web/login", "x", parent=SEAN, repo="acme/api")
    assert herdr.launched[0][2] == "web/login"
    launched = argv(system, sid)
    assert launched[launched.index("--session-id") + 1] == sid and launched[launched.index("--name") + 1] == "web/login"


def test_a_worktree_another_session_works_in_refuses_the_start_and_says_why(system, herdr):
    from coordinator.herdr import WorktreeBusy
    system.launcher.launches = True

    def busy(*args, **kwargs):
        raise WorktreeBusy("web/login", "/w", ["someone-else"])
    herdr.launch_in_worktree = busy
    with pytest.raises(Refused, match="could not start web/login: a Claude Session is already working on branch web/login"):
        system.launcher.start("free", "web/login", "x", parent=SEAN, repo="acme/api")
    failed = system.bus.find(key="web/login")
    assert failed.state is SessionState.FAILED and not failed.is_live


def test_an_ended_agent_of_ours_resumes_its_own_session_in_its_own_worktree(system, herdr, tmp_path):
    system.launcher.launches = True
    sid = system.launcher.start("free", "web/login", "x", parent=SEAN, repo="acme/api")
    system.launcher.stop(sid)
    system.bus.update_session(sid, ended="2026-01-01T00:00:00+00:00")
    old_token = system.bus.session(sid).token
    system.launcher.resume(sid)
    rec = system.bus.session(sid)
    assert rec.is_live and rec.state is SessionState.STARTING and rec.token != old_token
    resumed = argv(system, sid)
    assert resumed[resumed.index("--resume") + 1] == sid and "--session-id" not in resumed and resumed[-1] != "x"
    assert herdr.launched[-1][2:4] == ("web/login", rec.cwd)
    with pytest.raises(Refused, match="is running"):
        system.launcher.resume(sid)


def test_resuming_an_agent_whose_claude_still_runs_takes_it_back_without_a_second(system, herdr):
    from coordinator.herdr import Pane
    system.launcher.launches = True
    sid = system.launcher.start("free", "k", "x", parent=SEAN, repo="acme/api")
    system.bus.update_session(sid, ended="2026-01-01T00:00:00+00:00", state=SessionState.GONE)
    herdr.panes_now = [Pane("w1:p30", claude_session=sid)]
    system.launcher.resume(sid)
    assert system.bus.session(sid).is_live and len(herdr.launched) == 1


def test_resume_is_refused_while_another_session_holds_its_key_in_that_repo(system):
    sid = system.launcher.start("free", "k", "x", parent=SEAN, repo="acme/api")
    system.launcher.stop(sid)
    system.launcher.start("free", "k", "y", parent=SEAN, repo="acme/api")
    with pytest.raises(Refused, match="k is already working in acme/api"):
        system.launcher.resume(sid)


def test_our_agent_seen_running_again_is_live_again(system):
    from coordinator.herdr import Pane
    sid = system.launcher.start("free", "k", "x", parent=SEAN, repo="acme/api")
    system.launcher.stop(sid)
    system.tracker.sync([Pane("w1:p9", claude_session=sid)])
    assert system.bus.session(sid).is_live


def test_a_repo_with_no_commits_is_refused_up_front(system, tmp_path):
    clone(tmp_path / "Development" / "repos" / "acme" / "empty", commit=False)
    system.catalogs.repos._cache = None
    with pytest.raises(Refused, match="acme/empty has no commits yet"):
        system.launcher.start("free", "k", "x", parent=SEAN, repo="acme/empty")
