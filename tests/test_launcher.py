import json

import pytest

from conftest import add
from coordinator.model import SEAN, SessionKind, SessionState
from coordinator.system import Refused


def argv(system, name):
    return json.loads((system.launcher.state / "agents" / name / "launch.json").read_text())


def test_an_agent_starts_in_its_starters_repo_under_its_starter(system, tmp_path):
    add(system, "a", cwd=str(tmp_path), repo="acme/api")
    assert system.launcher.start("free", "look around", parent="a") == "free-1"
    rec = system.bus.session("free-1")
    assert (rec.parent, rec.task, rec.cwd, rec.repo, rec.kind) == ("a", "look around", str(tmp_path), "acme/api", SessionKind.AGENT)
    assert system.launcher.start("free", "again", parent="a") == "free-2"
    with pytest.raises(Refused, match="unknown Agent Type"):
        system.launcher.start("boss", "x", parent="a")


def test_only_real_clones_are_repos_and_sean_must_name_one(system, tmp_path, monkeypatch):
    assert system.catalogs.repo_list() == ["acme/api"]
    name = system.launcher.start("free", "x", parent=SEAN, repo="acme/api")
    assert system.bus.session(name).cwd == str(tmp_path / "Development" / "repos" / "acme" / "api")
    for bad in ("acme/notes", "acme/wt", "../etc"):
        with pytest.raises(Refused, match="no repo"):
            system.launcher.start("free", "x", parent=SEAN, repo=bad)
    with pytest.raises(Refused, match="name the repo"):
        system.launcher.start("free", "x", parent=SEAN)
    monkeypatch.setenv("HOME", str(tmp_path))
    system.config.change({"development_root": "~/Development"})
    assert system.catalogs.repo_list() == ["acme/api"]


def test_repos_are_listed_in_case_insensitive_order(system, tmp_path):
    for repo in ("Zeta/b", "alpha/a"):
        (tmp_path / "Development" / "repos" / repo / ".git").mkdir(parents=True)
    system.catalogs.repos._cache = None
    assert system.catalogs.repo_list() == ["acme/api", "alpha/a", "Zeta/b"]


def test_a_launch_opens_a_tab_in_the_starters_workspace(system, herdr, tmp_path):
    system.launcher.launches = True
    add(system, "a", cwd=str(tmp_path), workspace="w7")
    name = system.launcher.start("free", "x", parent="a")
    workspace, cwd, label, launched = herdr.launched[0]
    assert (workspace, cwd, label, launched) == ("w7", str(tmp_path), name, argv(system, name))
    assert system.bus.session(name).pane == "w1:p11"


def test_a_new_agent_gets_the_catalog_in_its_prompt(system, tmp_path):
    add(system, "a", cwd=str(tmp_path))
    name = system.launcher.start("free", "x", parent="a")
    prompt = (system.launcher.state / "agents" / name / "prompt.md").read_text()
    assert "The bus catalog." in prompt and "- free:" in prompt and "Repos an agent can start in: acme/api." in prompt
    assert system.bus.session(name).catalog_seen == system.bus.catalog_version()


def test_seans_agents_and_wired_sessions_get_remote_control_by_his_setting(system, tmp_path):
    add(system, "a", cwd=str(tmp_path))
    mine = system.launcher.start("free", "x", parent=SEAN, repo="acme/api")
    theirs = system.launcher.start("free", "x", parent="a")
    assert argv(system, mine)[argv(system, mine).index("--remote-control") + 1] == mine
    assert "--remote-control" not in argv(system, theirs)
    launch = system.launcher.wire_here("free", "w1:p1", "w1", str(tmp_path))
    assert launch.argv[launch.argv.index("--remote-control") + 1] == "sean-1"
    assert system.bus.session("sean-1").is_wired
    system.config.change({"remote_control_for_sean": False})
    assert "--remote-control" not in argv(system, system.launcher.start("free", "x", parent=SEAN, repo="acme/api"))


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
