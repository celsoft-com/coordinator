import argparse
import json

import pytest

from coordinator import cli, herdr, launch, recall
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401


def flag(args, name):
    return args[args.index(name) + 1] if name in args else None


def test_table_has_a_row_per_role_and_builds_args():
    rows = launch.table()
    assert set(rows) == {"overwatch", "coordinator", "planner", "maintainer", "maintenance", "repo", "review", "quality", "harness"}
    assert all(r["model"] == "opus" for r in rows.values())
    assert launch.claude_args("coordinator", "conv") == ["--model", "opus", "--remote-control", "coord-conv", "-n", "coord-conv"]
    assert launch.claude_args("planner", "reaper", resume="s1") == ["--model", "opus", "--remote-control", "planner-reaper", "-n", "planner-reaper", "--resume", "s1"]
    assert launch.claude_args("overwatch")[2:4] == ["--remote-control", "overwatch"]
    for role in ("maintainer", "maintenance", "repo", "review", "quality", "harness"):
        assert launch.claude_args(role) == ["--model", "opus"]
    assert [launch.role_of({"role": r}) for r in (None, "dev", "maintainer", "quality", "security", "code-quality")] == ["repo", "repo", "maintainer", "quality", "review", "review"]
    assert launch.without_overrides(["--permission-mode", "auto", "--model", "sonnet", "--remote-control=x", "-n", "y"]) == ["--permission-mode", "auto"]


@pytest.mark.parametrize("role, argv, reported, typed, problem", [
    ("coordinator", ["claude", "--model", "opus", "--remote-control", "coord-conv"], None, [], None),
    ("coordinator", ["claude", "--resume", "s1"], "claude-sonnet-5-5", ["/model opus", "/remote-control coord-conv"], None),
    ("coordinator", ["claude", "--resume", "s1"], "claude-opus-5-5", ["/remote-control coord-conv"], None),
    ("overwatch", ["claude"], "claude-opus-5-5", ["/remote-control overwatch"], None),
    ("repo", ["claude", "--model", "sonnet"], None, [], "launched with --model sonnet"),
    ("repo", ["claude", "--model", "opus", "--remote-control", "pages"], None, [], "Remote Control is on as pages, the table says off"),
    ("coordinator", ["claude", "--model", "opus", "--remote-control", "coord-other"], None, [], "the table says coord-conv"),
])
def test_check_sets_what_is_missing_and_exits_on_a_mismatch(role, argv, reported, typed, problem):
    result = launch.plan_check(launch.expected(role, "conv"), argv, reported)
    assert result["typed"] == typed
    assert result["exit"] == bool(problem) and (not problem or problem in result["problems"][0])


def test_check_records_the_result_and_types_the_commands(tmp_path, monkeypatch):
    monkeypatch.setattr(launch, "HOOKS", tmp_path)
    monkeypatch.setattr(launch.time, "sleep", lambda s: None)
    typed, argv = [], {"now": ["claude", "--resume", "s1"]}

    def call(*args):
        if args[:2] == ("pane", "process-info"):
            return {"process_info": {"foreground_processes": [{"argv": argv["now"]}]}}
        if args[:2] == ("agent", "get"):
            return {"agent": {"agent_status": "idle"}}
        typed.append(args[3])
        return {}

    monkeypatch.setattr(herdr, "call", call)
    launch.check("coordinator", "conv", "s1", "w1:p1", "claude-opus-5-5")
    assert typed == ["/remote-control coord-conv"]
    assert launch.state("s1") == {"model": "opus", "remote_control": "coord-conv"}
    argv["now"] = ["claude", "--model", "haiku"]
    launch.check("repo", None, "s2", "w1:p2", None)
    assert typed[-1] == "/exit" and "haiku" in launch.state("s2")["launch_problems"][0]
    assert len((tmp_path / "launch.log").read_text().splitlines()) == 2


def test_every_launch_path_takes_model_and_remote_control_from_the_table(dirs, monkeypatch):  # noqa: F811
    started = []
    effort = Effort.create("conv", "default")
    effort.update_settings(agent_args=["--permission-mode", "auto", "--model", "sonnet"])
    monkeypatch.setenv("HERDR_WORKSPACE_ID", "w2")
    monkeypatch.setattr(herdr, "agents", lambda: [])
    monkeypatch.setattr(herdr, "create_tab", lambda *a: ("w2:t1", "w2:p1"))
    monkeypatch.setattr(herdr, "start_agent", lambda name, pane, kind, args: started.append((name, args)))
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: None)
    monkeypatch.setattr(herdr, "prompt", lambda *a: None)
    cli.cmd_launch(argparse.Namespace(slug="conv", brief=None))
    name, args = started[-1]
    assert (flag(args, "--model"), flag(args, "--remote-control"), flag(args, "-n")) == ("opus", "coord-conv", "coord-conv")
    for role in ("repo", "review", "quality", "maintainer"):
        cli.start_in_pane(effort, f"conv-{role}", "w3:p1", "claude", role, resume="s9" if role == "repo" else None)
        args = started[-1][1]
        assert args.count("--model") == 1 and flag(args, "--model") == "opus" and "--remote-control" not in args and "sonnet" not in args
        hooks = json.loads((effort.dir / "agents" / f"conv-{role}.settings.json").read_text())["hooks"]["SessionStart"]
        assert hooks[1]["matcher"] == "startup|resume" and f"coordinator.launch hook {role}" in hooks[1]["hooks"][0]["command"]
    assert flag(started[1][1], "--resume") == "s9"
    cli.start_in_pane(effort, "conv-codex", "w3:p1", "codex", "repo")
    assert "--model" not in started[-1][1]


def test_revive_and_rotate_use_the_members_role(dirs, monkeypatch):  # noqa: F811
    effort = Effort.create("conv", "default")
    effort.enlist("conv-sec", pane_id="w2:p3", cwd="/x", kind="claude", role="security", session="s-old")
    seen = []
    monkeypatch.setattr(cli, "start_in_pane", lambda effort, name, pane, kind, role, resume=None, **where: seen.append((name, role, resume)))
    monkeypatch.setattr(cli, "reaped", lambda effort, name: effort.roster[name])
    monkeypatch.setattr(cli, "record_session", lambda effort, name: "s-old")
    cli.revive(effort, "conv-sec")
    assert seen == [("conv-sec", "review", "s-old")]


def test_status_shows_model_and_remote_control(dirs, tmp_path, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setattr(launch, "HOOKS", tmp_path)
    launch.record("s1", {"model": "opus", "remote_control": None, "problems": []})
    effort = Effort.create("conv", "default")
    effort.enlist("conv-pages", pane_id="w2:p3", cwd="/x", kind="claude", role="dev", session="s1")
    monkeypatch.setattr(herdr, "snapshot", lambda: {"agents": [], "workspaces": [], "tabs": []})
    monkeypatch.setattr(herdr, "space_names", lambda snap: {})
    cli.cmd_status(argparse.Namespace(effort="conv"))
    row = json.loads(capsys.readouterr().out)["roster"][0]
    assert (row["model"], row["remote_control"]) == ("opus", "off")
    assert recall.settings_file(effort, "conv-pages", "repo").exists()
