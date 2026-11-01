import json
import shlex
import uuid

import pytest

from conftest import add, clone
from coordinator.model import SEAN, SessionKind, SessionState
from coordinator.system import Refused

API = "acme/api"


def argv(system, session):
    return json.loads((system.launcher.state / "agents" / session.id / "launch.json").read_text())


def test_an_agent_starts_in_a_new_lane_of_its_starters_repo(system, tmp_path):
    add(system, "a", repo=API, key="main-work")
    s = system.launcher.start("free", "look", "look around", parent=f"{API}@main-work")
    assert uuid.UUID(s.id) and s.address == "acme/api@look" and s.kind is SessionKind.AGENT
    assert (s.parent, s.task, s.repo) == ("acme/api@main-work", "look around", API)
    assert s.cwd == str(tmp_path / "Development" / "worktrees" / "look" / "acme" / "api")
    with pytest.raises(Refused, match="unknown Agent Type"):
        system.launcher.start("boss", "x", "x", parent=SEAN, repo=API)


def test_only_real_clones_with_commits_are_repos_and_sean_must_name_one(system, tmp_path, monkeypatch):
    assert system.catalogs.repo_list() == [API]
    for bad in ("acme/notes", "acme/wt", "../etc"):
        with pytest.raises(Refused, match="no repo"):
            system.launcher.start("free", "k", "x", parent=SEAN, repo=bad)
    with pytest.raises(Refused, match="name the repo"):
        system.launcher.start("free", "k", "x", parent=SEAN)
    clone(tmp_path / "Development" / "repos" / "acme" / "empty", commit=False)
    system.catalogs.repos._cache = None
    with pytest.raises(Refused, match="acme/empty has no commits yet"):
        system.launcher.start("free", "k", "x", parent=SEAN, repo="acme/empty")
    monkeypatch.setenv("HOME", str(tmp_path))
    system.config.change({"development_root": "~/Development"})
    assert system.catalogs.repo_list() == [API, "acme/empty"]


def test_repos_are_listed_in_case_insensitive_order(system, tmp_path):
    for repo in ("Zeta/b", "alpha/a"):
        clone(tmp_path / "Development" / "repos" / repo)
    system.catalogs.repos._cache = None
    assert system.catalogs.repo_list() == [API, "alpha/a", "Zeta/b"]


def test_a_lane_has_one_live_agent_but_lanes_repeat_across_repos(system, tmp_path):
    clone(tmp_path / "Development" / "repos" / "acme" / "web")
    system.catalogs.repos._cache = None
    first = system.launcher.start("free", "web/login", "x", parent=SEAN, repo=API)
    system.launcher.start("free", "web/login", "x", parent=SEAN, repo="acme/web")
    with pytest.raises(Refused, match="acme/api@web/login already has an agent running"):
        system.launcher.start("free", "web/login", "x", parent=SEAN, repo=API)
    system.launcher.stop(first.address)
    system.launcher.start("free", "web/login", "x", parent=SEAN, repo=API)


@pytest.mark.parametrize("lane", ["a..b", "has space", "-x", "x.lock", "x/", "a//b", ""])
def test_a_lane_must_be_a_git_branch_name(system, lane):
    with pytest.raises(Refused, match="git branch name"):
        system.launcher.start("free", lane, "x", parent=SEAN, repo=API)


def test_a_launch_runs_in_a_worktree_named_by_its_lane_with_claudes_name_and_id_set(system, herdr, tmp_path):
    system.launcher.launches = True
    s = system.launcher.start("free", "web/login", "x", parent=SEAN, repo=API)
    dev = tmp_path / "Development"
    folder = system.launcher.state / "agents" / s.id
    assert herdr.launched == [(str(dev / "repos" / "acme" / "api"), API, "web/login", str(dev / "worktrees" / "web" / "login" / "acme" / "api"),
                               ["sh", str(folder / "launch.sh")])]
    assert (folder / "launch.sh").read_text() == f"exec {shlex.join(argv(system, s))}\n"
    assert system.bus.session(s.id).pane == "w1:p11"
    launched = argv(system, s)
    assert launched[launched.index("--session-id") + 1] == s.id and launched[launched.index("--name") + 1] == "acme/api@web/login"


def test_an_agent_is_told_its_repo_lane_address_and_worktree_and_the_catalog(system, tmp_path):
    s = system.launcher.start("free", "web/login", "x", parent=SEAN, repo=API)
    prompt = (system.launcher.state / "agents" / s.id / "prompt.md").read_text()
    assert f"Your repo is {API}, your lane is web/login, and your lane address is acme/api@web/login" in prompt
    assert f"You work in the worktree {s.cwd} on branch web/login" in prompt
    assert "Sean started you" in prompt and "The bus catalog." in prompt and "- issue_open (slug, title, description?, repo?, holder?)" in prompt


def test_seans_agents_get_remote_control_by_his_setting(system):
    add(system, "a", repo=API, key="main")
    mine = system.launcher.start("free", "mine", "x", parent=SEAN, repo=API)
    theirs = system.launcher.start("free", "theirs", "x", parent=f"{API}@main")
    assert argv(system, mine)[argv(system, mine).index("--remote-control") + 1] == "acme/api@mine"
    assert "--remote-control" not in argv(system, theirs)
    system.config.change({"remote_control_for_sean": False})
    assert "--remote-control" not in argv(system, system.launcher.start("free", "later", "x", parent=SEAN, repo=API))


def test_only_a_live_agent_is_stopped_by_its_lane_address(system):
    add(system, "u", kind=SessionKind.USER, repo=API, key="mine")
    with pytest.raises(Refused, match="one of Sean's own Sessions"):
        system.launcher.stop(f"{API}@mine")
    s = system.launcher.start("free", "k", "x", parent=SEAN, repo=API)
    system.launcher.stop(s.address)
    assert system.bus.session(s.id).state is SessionState.STOPPED and not system.bus.session(s.id).is_live
    with pytest.raises(Refused, match="no agent is running at acme/api@k"):
        system.launcher.stop(s.address)


def test_a_worktree_another_session_works_in_refuses_the_start_and_says_why(system, herdr):
    from coordinator.herdr import WorktreeBusy
    system.launcher.launches = True

    def busy(*args, **kwargs):
        raise WorktreeBusy("web/login", "/w", ["someone-else"])
    herdr.launch_in_worktree = busy
    with pytest.raises(Refused, match="could not start acme/api@web/login: a Claude Session is already working on branch web/login"):
        system.launcher.start("free", "web/login", "x", parent=SEAN, repo=API)
    failed = system.bus.lane("acme/api@web/login")
    assert failed.state is SessionState.FAILED and not failed.is_live
