import argparse
import json

import pytest

from coordinator import bus, cli, herdr, launch, recall
from coordinator.effort import Effort
from test_core import dirs  # noqa: F401


def flag(args, name):
    return args[args.index(name) + 1] if name in args else None


def test_table_has_a_row_per_role_and_builds_args():
    rows = launch.table()
    assert set(rows) == {"overwatch", "coordinator", "planner", "maintainer", "maintenance", "repo", "review", "quality", "harness", "architect"}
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
    assert bus.read(["launch", "s2", "model"]) == "haiku"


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


def test_an_architect_queue_run_keeps_remote_control_off_and_its_launch_check_never_types_it_back(dirs, monkeypatch):  # noqa: F811
    assert launch.expected("architect")["remote_control"] == "architect"
    assert "--remote-control" not in launch.claude_args("architect", remote_control=False)
    want = launch.expected("architect", remote_control=False)
    assert want["remote_control"] is None and launch.plan_check(want, ["claude", "--model", "opus"], None)["typed"] == []
    # Started with it on anyway, the run is a launch bug and exits rather than being opened to Sean.
    assert launch.plan_check(want, ["claude", "--model", "opus", "--remote-control", "architect"], None)["exit"]
    effort = Effort.architect()
    started = []
    monkeypatch.setattr(herdr, "start_agent", lambda name, pane, kind, args: started.append(args))
    cli.start_in_pane(effort, "architect", "w3:p1", "claude", "architect", remote_control=False)
    hook = json.loads((effort.dir / "agents" / "architect.settings.json").read_text())["hooks"]["SessionStart"][1]["hooks"][0]["command"]
    assert "--remote-control" not in started[-1] and hook.endswith(f"coordinator.launch hook architect \"\" {launch.OFF}")
    cli.start_in_pane(effort, "architect", "w3:p1", "claude", "architect")
    hook = json.loads((effort.dir / "agents" / "architect.settings.json").read_text())["hooks"]["SessionStart"][1]["hooks"][0]["command"]
    assert flag(started[-1], "--remote-control") == "architect" and launch.OFF not in hook
    # The hook passes it on to the check it starts.
    popen = []
    monkeypatch.setattr(launch.subprocess, "Popen", lambda cmd, **kw: popen.append(cmd))
    monkeypatch.setattr(launch.sys, "stdin", __import__("io").StringIO(json.dumps({"source": "startup", "session_id": "s1"})))
    launch.hook("architect", None, remote_control=False)
    assert popen[-1][-1] == launch.OFF


def test_revive_and_rotate_use_the_members_role(dirs, monkeypatch):  # noqa: F811
    effort = Effort.create("conv", "default")
    effort.enlist("conv-sec", pane_id="w2:p3", cwd="/x", kind="claude", role="security", session="s-old")
    seen = []
    monkeypatch.setattr(cli, "start_in_pane", lambda effort, name, pane, kind, role, resume=None, **where: seen.append((name, role, resume)))
    monkeypatch.setattr(cli, "left", lambda effort, name: effort.roster[name])
    monkeypatch.setattr(herdr, "pane_open", lambda pane: True)
    monkeypatch.setattr(cli, "record_session", lambda effort, name: "s-old")
    cli.revive(effort, "conv-sec")
    # The Roster role, so its angle reaches its role files; start_in_pane takes the Agent Table row from it.
    assert seen == [("conv-sec", "security", "s-old")]


def test_status_shows_model_and_remote_control(dirs, tmp_path, monkeypatch, capsys):  # noqa: F811
    launch.record("s1", {"model": "opus", "remote_control": None, "problems": []})
    effort = Effort.create("conv", "default")
    effort.enlist("conv-pages", pane_id="w2:p3", cwd="/x", kind="claude", role="dev", session="s1")
    monkeypatch.setattr(herdr, "snapshot", lambda: {"agents": [], "workspaces": [], "tabs": []})
    monkeypatch.setattr(herdr, "space_names", lambda snap: {})
    cli.cmd_status(argparse.Namespace(effort="conv"))
    row = json.loads(capsys.readouterr().out)["roster"][0]
    assert (row["model"], row["remote_control"]) == ("opus", "off")
    assert recall.settings_file(effort, "conv-pages", "repo").exists()


def bus_tools(args):
    # The bus MCP server reaches the Session through --mcp-config, and its tools are allowed without a prompt.
    config = flag(args, "--mcp-config")
    return bool(config) and "bus" in json.loads(open(config).read())["mcpServers"] and flag(args, "--allowedTools") == "mcp__bus"


def test_every_role_in_the_agent_table_launches_with_the_bus_mcp_tools(dirs, monkeypatch):  # noqa: F811
    from pathlib import Path
    from coordinator import identity, plans
    from coordinator.effort import ROOT
    started, roles = {}, set(launch.table())
    effort = Effort.create("conv", "default")
    monkeypatch.setenv("HERDR_WORKSPACE_ID", "w2")
    monkeypatch.setattr(herdr, "agents", lambda: [])
    monkeypatch.setattr(herdr, "create_tab", lambda *a: ("w2:t1", "w2:p1"))
    monkeypatch.setattr(herdr, "start_agent", lambda name, pane, kind, args: started.__setitem__(name, args))
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: None)
    monkeypatch.setattr(herdr, "call", lambda *a: {})
    monkeypatch.setattr(herdr, "prompt", lambda *a: None)
    cli.cmd_launch(argparse.Namespace(slug="conv", brief=None))
    assert bus_tools(started["coord-conv"])
    cli.start_planner("arch")
    assert bus_tools(started[plans.name("arch")])
    for role in roles - {"overwatch", "coordinator", "planner"}:
        cli.start_in_pane(effort, f"conv-{role}", "w3:p1", "claude", role)
        assert bus_tools(started[f"conv-{role}"]), role
    # Sean starts the Overwatcher, and Herdr restores any pane bare, so a Session in this repo gets the tools from its .mcp.json:
    # the bus server, approved and allowed in the project settings, with a headersHelper that finds the pane's token.
    server = json.loads((ROOT / ".mcp.json").read_text())["mcpServers"]["bus"]
    assert server["url"] == f"http://127.0.0.1:{bus.PORT}/mcp" and server["headersHelper"].endswith("/.claude/hooks/bus-token")
    assert (ROOT / ".claude" / "hooks" / "bus-token").stat().st_mode & 0o111
    settings = json.loads((ROOT / ".claude" / "settings.json").read_text())
    assert "bus" in settings["enabledMcpjsonServers"] and "mcp__bus" in settings["permissions"]["allow"]
    monkeypatch.setenv("HERDR_PANE_ID", "w0:p1")
    for role, slug in (("overwatch", ""), ("coordinator", "conv"), ("planner", "plan:arch")):
        monkeypatch.setenv("HERDR_PANE_ID", f"w0:p{len(slug)}")
        identity.start_role(role, slug, {"session_id": f"s-{role}"}, None)
        token = Path(identity.agents_dir() / "panes" / f"w0:p{len(slug)}.token").read_text().strip()
        assert bus.get().call("identify", (token, None))["role"] == role
        assert bus.read(["agents", {"overwatch": "overwatch", "coordinator": "coord-conv", "planner": plans.name("arch")}[role], "mcp"]) is True


def headers_helper():
    import importlib.machinery
    import importlib.util
    from coordinator.effort import ROOT
    loader = importlib.machinery.SourceFileLoader("bus_token", str(ROOT / ".claude" / "hooks" / "bus-token"))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader("bus_token", loader))
    loader.exec_module(module)
    return module


def test_the_headers_helper_gives_a_session_its_token(dirs, monkeypatch, capsys):  # noqa: F811
    import os
    import subprocess
    import time
    from coordinator import identity
    from coordinator.effort import ROOT
    helper = headers_helper()
    monkeypatch.setenv("COORD_BUS_DIR", str(bus.DIR))
    monkeypatch.setenv("HERDR_PANE_ID", "w5:p1")
    monkeypatch.delenv("COORD_AGENT_TOKEN", raising=False)
    # The Claude above the test, if any, is not this Session's: fake its start so the result never hangs on who runs it.
    monkeypatch.setattr(helper, "claude_started", lambda: time.time())
    identity.pane_token("w5:p1", "pane-token")
    helper.main()
    assert json.loads(capsys.readouterr().out) == {"Authorization": "Bearer pane-token"}
    env = {**os.environ, "COORD_AGENT_TOKEN": "env-token"}
    out = subprocess.run([str(ROOT / ".claude" / "hooks" / "bus-token")], env=env, capture_output=True, text=True, check=True).stdout
    assert json.loads(out) == {"Authorization": "Bearer env-token"}


def test_the_headers_helper_refuses_a_pane_token_older_than_its_session(dirs, monkeypatch):  # noqa: F811
    import time
    from coordinator import identity
    helper = headers_helper()
    monkeypatch.setenv("COORD_BUS_DIR", str(bus.DIR))
    monkeypatch.setattr(helper.time, "sleep", lambda _: None)
    identity.pane_token("w5:p2", "old-token")
    assert helper.pane_token("w5:p2", started=lambda: time.time() + helper.EARLY + 60) is None


def test_ps_elapsed_time_reads_every_form():
    elapsed = headers_helper().elapsed
    assert elapsed("00:07") == 7
    assert elapsed("13:44") == 13 * 60 + 44
    assert elapsed("07:20:00") == 7 * 3600 + 20 * 60
    assert elapsed("2-01:00:05") == 2 * 86400 + 3605


def test_a_claude_started_in_the_repeated_dst_hour_still_gets_its_pane_token(dirs, monkeypatch):  # noqa: F811
    import os
    import time
    from datetime import datetime, timezone
    from coordinator import identity
    helper = headers_helper()
    monkeypatch.setenv("COORD_BUS_DIR", str(bus.DIR))
    monkeypatch.setattr(helper.time, "sleep", lambda _: None)
    tz = os.environ.get("TZ")
    os.environ["TZ"] = "America/Los_Angeles"
    time.tzset()
    try:
        # 01:41:16 local on 2026-11-01 happens twice in Los Angeles; this Claude started in the first one (PDT).
        started = datetime(2026, 11, 1, 8, 41, 16, tzinfo=timezone.utc).timestamp()
        now = started + 13 * 60 + 44
        rows = {100: "200  00:01 /bin/zsh", 200: "1  13:44 /Users/x/.local/bin/claude"}
        assert helper.claude_started(100, read=lambda pid: rows[pid], now=lambda: now) == started
        identity.pane_token("w5:p3", "dst-token")
        path = bus.DIR / "agents" / "panes" / "w5:p3.token"
        os.utime(path, (started + 30, started + 30))
        assert helper.pane_token("w5:p3", started=lambda: helper.claude_started(100, read=lambda pid: rows[pid], now=lambda: now)) == "dst-token"
    finally:
        if tz is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = tz
        time.tzset()


def test_a_review_agent_starts_as_its_row_with_its_angle_for_its_role_files(dirs, monkeypatch):  # noqa: F811
    effort = Effort.create("conv", "default")
    monkeypatch.setattr(herdr, "start_agent", lambda name, pane, kind, args: None)
    cli.start_in_pane(effort, "conv-sec", "w3:p1", "claude", "security")
    assert bus.read(["agents", "conv-sec", "role"]) == "review"
    hooks = json.loads((effort.dir / "agents" / "conv-sec.settings.json").read_text())["hooks"]["SessionStart"]
    assert any(h["hooks"][0]["command"].endswith('coordinator.roles part 1 "security"') for h in hooks)
