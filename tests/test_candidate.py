import argparse

import pytest

from coordinator import bus, candidate, cli, identity, readiness, repair, system
from test_land import git, live  # noqa: F401


def commit(cwd, path, text="x"):
    (cwd / path).parent.mkdir(parents=True, exist_ok=True)
    (cwd / path).write_text(text)
    git(cwd, "add", path)
    git(cwd, "commit", "-q", "-m", f"add {path}")


def test_a_clean_branch_on_top_of_main_has_no_findings(live):  # noqa: F811
    found = candidate.check(live["wt"], "maintenance")
    assert found["problems"] == [] and found["stale"] == []
    assert found["branch"] == "maint/demo-p1" and found["main"] == "main" and found["base"] == live["base"]
    assert found["head"] == git(live["wt"], "rev-parse", "HEAD") and found["commits"][0].endswith("docs: a rule")


@pytest.mark.parametrize("setup, role, finding", [
    (lambda live: (live["wt"] / "rollout.md").write_text("x"), "maintenance", "uncommitted files: rollout.md"),
    (lambda live: git(live["wt"], "checkout", "-q", "--detach"), "maintenance", "detached head"),
    (lambda live: commit(live["wt"], "src/coordinator/cli.py"), "harness", "changed paths a Harness Agent may not: src/coordinator/cli.py"),
])
def test_each_problem_refuses_both_the_ready_check_and_a_landing(live, setup, role, finding):  # noqa: F811
    setup(live)
    assert any(finding in p for p in candidate.check(live["wt"], role)["problems"])
    for judge in (candidate.ready, candidate.fit):
        with pytest.raises(system.LandError, match=finding) as refused:
            judge(live["wt"], role)
        assert refused.value.kind == "worker"


def test_a_harness_branch_inside_its_paths_and_any_other_role_anywhere_is_fit(live):  # noqa: F811
    commit(live["wt"], "harness/skills/x/SKILL.md")
    assert candidate.check(live["wt"], "harness")["problems"] == []
    commit(live["wt"], "src/coordinator/cli.py")
    assert candidate.check(live["wt"], "maintenance")["problems"] == []


def test_the_main_checkout_itself_is_never_a_candidate(live):  # noqa: F811
    assert any("not a linked worktree" in p for p in candidate.check(live["main"])["problems"])


def test_a_branch_behind_main_or_with_nothing_past_it_is_stale_so_only_the_ready_check_refuses(live):  # noqa: F811
    commit(live["main"], "b.txt")
    found = candidate.fit(live["wt"])
    assert found["problems"] == [] and found["stale"][0].startswith("it is not on top of local main")
    with pytest.raises(system.LandError, match="rebase onto main"):
        candidate.ready(live["wt"])
    git(live["wt"], "reset", "-q", "--hard", "main")
    assert candidate.check(live["wt"])["stale"] == ["it has no commits of its own past main"]


def test_ready_check_and_land_both_judge_a_harness_agent_by_its_role(live, capsys):  # noqa: F811
    work = live["work"]
    work.enlist("demo-p1", **{**work.roster["demo-p1"], "role": "harness"})
    commit(live["wt"], "src/coordinator/cli.py")
    identity.launch("harness-x", "harness", "harness:", "overwatch")
    bus.call("agent.update", id="harness-x", cwd=str(live["wt"]), worktree=str(live["wt"]))
    with pytest.raises(bus.Refused, match="changed paths a Harness Agent may not: src/coordinator/cli.py"):
        repair.ready_check({"id": "harness-x", "role": "harness", "effort": "harness:"})
    readiness.mark("demo-p1", git(live["wt"], "rev-parse", "HEAD"))
    head = git(live["wt"], "rev-parse", "HEAD")
    with pytest.raises(system.LandError, match=r"^\[worker\] .*changed paths a Harness Agent may not: src/coordinator/cli.py"):
        cli.cmd_land(argparse.Namespace(effort="maintenance:demo", agent="demo-p1", since=None, head=head))
    assert git(live["main"], "rev-parse", "HEAD") == live["base"]
    assert not bus.call("agent.get", id="demo-p1").get("ready")
