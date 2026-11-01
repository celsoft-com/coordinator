import io
import json
import subprocess
import sys
from contextlib import redirect_stdout

import pytest

from conftest import register, with_tools
from coordinator import actions, bus, busserver
from coordinator.effort import Effort

from test_core import dirs  # noqa: F401
from test_identity import mcp, served  # noqa: F401


def caller(role, effort="", id=None):
    return {"id": id or role, "role": role, "effort": effort}


def lookup(agents):
    return lambda agent_id: agents.get(agent_id)


def test_every_action_is_listed_with_a_schema_the_bus_server_offers():
    for name, (description, schema, _) in actions.TOOLS.items():
        assert busserver.LOCAL[name][:2] == (description, schema) and name not in busserver.TOOLS
        assert set(schema.get("required", [])) <= set(schema["properties"]), name
    # Every action Sean's briefs name has a tool.
    assert {"plan_ask", "plan_handoff", "plan_answer", "plan_tell", "report_set", "report_show", "hold", "decide", "note", "resolve", "doing",
            "spawn", "tell", "brief", "choose", "approve", "land", "restart_overwatcher", "architect_save"} <= set(busserver.LOCAL)


@pytest.mark.parametrize("name,role", [("land", "maintainer"), ("land", "coordinator"), ("tell", "maintenance"), ("hold", "planner"),
                                       ("plan_handoff", "coordinator"), ("plan_answer", "planner"), ("restart_overwatcher", "maintainer")])
def test_a_role_may_not_run_a_tool_that_is_not_for_it(name, role):
    with pytest.raises(bus.Refused, match=f"not for a {role}"):
        actions.command(name, caller(role, "plan:x" if role == "planner" else ""), {"agent": "a", "text": "t", "qid": "q1"}, lookup({}))


def test_each_role_acts_on_its_own_effort_and_the_maintainer_names_its_maintenance_effort():
    words, env = actions.command("hold", caller("coordinator", "conv", "coord-conv"), {"reason": "waiting on p2"}, lookup({}))
    assert words == ["--effort", "conv", "hold", "waiting on p2"] and env["COORD_EFFORT"] == "conv"
    with pytest.raises(bus.Refused, match="only on its own Effort"):
        actions.command("hold", caller("coordinator", "conv"), {"effort": "other", "clear": True}, lookup({}))
    assert actions.command("hold", caller("maintainer"), {"effort": "bus-repair", "clear": True}, lookup({}))[0] == ["--effort", "maintenance:bus-repair", "hold", "--clear"]
    with pytest.raises(bus.Refused, match="names the Maintenance Effort"):
        actions.command("hold", caller("maintainer"), {"clear": True}, lookup({}))
    assert actions.command("report_show", caller("harness", "harness:"), {}, lookup({}))[0] == ["--effort", "harness:", "report", "show"]
    assert actions.command("report_show", caller("overwatch"), {}, lookup({}))[0] == ["report", "show"]


def test_arguments_become_the_cli_words_the_command_takes():
    words, _ = actions.command("report_set", caller("maintainer"), {
        "effort": "web", "state": "working", "summary": "Building p2", "short": "p2", "link": [["PR", "https://x/1"]], "drop": ["old"]}, lookup({}))
    assert words == ["--effort", "maintenance:web", "report", "set", "--state", "working", "--summary", "Building p2", "--short", "p2",
                     "--link", "PR", "https://x/1", "--drop", "old"]
    words, _ = actions.command("decide", caller("coordinator", "conv"), {"about": "a", "context": "c", "background": "b", "choice": ["Yes", "No"]}, lookup({}))
    assert words[-4:] == ["--choice", "Yes", "--choice", "No"]
    with pytest.raises(TypeError, match="missing: background"):
        actions.command("decide", caller("coordinator", "conv"), {"about": "a", "context": "c"}, lookup({}))
    with pytest.raises(TypeError, match="missing: summary"):
        actions.command("report_set", caller("coordinator", "conv"), {"state": "done"}, lookup({}))
    with pytest.raises(TypeError, match="unknown arguments: color"):
        actions.command("hold", caller("coordinator", "conv"), {"color": "red"}, lookup({}))


def test_a_lead_drives_only_the_agents_it_leads_and_the_overwatcher_any():
    agents = {"conv-api": {"lead": "coord-conv", "effort": "conv"}, "conv-sec": {"lead": "conv-api", "effort": "conv"},
              "web-api": {"lead": "coord-web", "effort": "web"}}
    me = caller("coordinator", "conv", "coord-conv")
    assert actions.command("tell", me, {"agent": "conv-api", "text": "rebase", "expect": 10}, lookup(agents))[0] == [
        "--effort", "conv", "tell", "conv-api", "rebase", "--expect", "10"]
    # A Review Agent's lead is the agent it reviews for, but it is still on the Coordinator's Roster.
    assert actions.command("choose", me, {"agent": "conv-sec", "option": "1"}, lookup(agents))[0][-3:] == ["choose", "conv-sec", "1"]
    with pytest.raises(bus.Refused, match="not an agent you lead"):
        actions.command("approve", me, {"agent": "web-api"}, lookup(agents))
    with pytest.raises(bus.Refused, match="no agent ghost"):
        actions.command("brief", me, {"agent": "ghost"}, lookup(agents))
    assert actions.command("approve", caller("overwatch"), {"agent": "web-api"}, lookup(agents))[0] == ["approve", "web-api"]
    workers = {"bus-repair-p4": {"lead": "maintainer", "effort": "maintenance:bus-repair"}}
    assert actions.command("brief", caller("maintainer"), {"effort": "bus-repair", "agent": "bus-repair-p4"}, lookup(workers))[0] == [
        "--effort", "maintenance:bus-repair", "brief", "bus-repair-p4"]


def test_a_planner_acts_only_on_its_own_plan_and_the_overwatcher_names_one():
    me = caller("planner", "plan:reaper", "planner-reaper")
    words, env = actions.command("plan_ask", me, {"text": "how do slots work?"}, lookup({}))
    assert words == ["plan", "ask", "reaper", "how do slots work?"] and env["COORD_PLAN"] == "reaper"
    assert actions.command("plan_handoff", me, {}, lookup({}))[0] == ["plan", "handoff", "reaper"]
    with pytest.raises(bus.Refused, match="only on its own Plan"):
        actions.command("plan_check", me, {"slug": "other"}, lookup({}))
    assert actions.command("plan_answer", caller("overwatch"), {"slug": "reaper", "qid": "q2", "text": "two"}, lookup({}))[0] == [
        "plan", "answer", "reaper", "q2", "two"]
    with pytest.raises(TypeError, match="missing: slug"):
        actions.command("plan_tell", caller("overwatch"), {"text": "landed"}, lookup({}))
    arch = caller("architect", "architect:", "architect")
    assert actions.command("plan_review", arch, {"slug": "reaper", "verdict": "accepted", "note": "fits"}, lookup({}))[0] == [
        "plan", "review", "reaper", "accepted", "fits"]
    with pytest.raises(bus.Refused, match="plan_review is not for a planner"):
        actions.command("plan_review", me, {"slug": "reaper", "verdict": "accepted", "note": "mine"}, lookup({}))


def test_a_tool_runs_as_its_caller_with_its_token_pane_and_effort(monkeypatch):
    tokens = register(("coord-conv", "coordinator", "conv", "overwatch", "w2:p1"))
    me = {**bus.call("identify", auth=(tokens["coord-conv"], None)), "token": tokens["coord-conv"]}
    seen = {}

    def runner(words, env, timeout=None):
        seen.update(words=words, env=env)
        return subprocess.CompletedProcess(words, 0, '{"held":"conv"}\n', "")

    monkeypatch.setattr(actions, "execute", runner)
    assert actions.run("hold", me, reason="bus first") == {"held": "conv"} and seen["words"] == ["--effort", "conv", "hold", "bus first"]
    assert seen["env"]["COORD_AGENT_TOKEN"] == tokens["coord-conv"] and seen["env"]["HERDR_PANE_ID"] == "w2:p1" and seen["env"]["COORD_AGENT_ID"] == "coord-conv"
    monkeypatch.setattr(actions, "execute", lambda words, env, timeout=None: subprocess.CompletedProcess(words, 1, "", "no Effort named conv\n"))
    with pytest.raises(bus.Refused, match="no Effort named conv"):
        actions.run("hold", me, clear=True)
    with pytest.raises(bus.Refused, match="carries its agent's token"):
        actions.run("hold", None, clear=True)


def test_a_tool_whose_own_argument_is_name_runs(monkeypatch):
    tokens = register(("maintainer", "maintainer", "", "overwatch", "w2:p1"))
    me = {**bus.call("identify", auth=(tokens["maintainer"], None)), "token": tokens["maintainer"]}
    seen = {}
    monkeypatch.setattr(actions, "execute", lambda words, env, timeout=None: seen.update(words=words) or subprocess.CompletedProcess(words, 0, "{}", ""))
    actions.TOOLS["work_start"][2](me, id="k1", name="br-queue")
    assert seen["words"][-2:] == ["--name", "br-queue"]


def test_an_action_past_its_timeout_says_it_may_have_partly_run(monkeypatch):
    # "was stopped" read as nothing happened, so a caller might run it again and apply it twice.
    tokens = register(("coord-conv", "coordinator", "conv", "overwatch", "w2:p1"))
    me = {**bus.call("identify", auth=(tokens["coord-conv"], None)), "token": tokens["coord-conv"]}

    def slow(words, env, timeout=None):
        raise subprocess.TimeoutExpired(words, actions.TIMEOUT)

    monkeypatch.setattr(actions, "execute", slow)
    with pytest.raises(bus.Refused, match="hold for coord-conv took over 900 seconds and was killed; it may have partly run, so check"):
        actions.run("hold", me, reason="bus first")


def test_the_architect_acts_on_the_architect_page_and_saves_the_design():
    me = caller("architect", "architect:", "architect")
    assert actions.command("hold", me, {"reason": "waiting on Sean"}, lookup({}))[0] == ["--effort", "architect:", "hold", "waiting on Sean"]
    assert actions.command("architect_save", me, {"message": "gap 7"}, lookup({}))[0] == ["architect", "save", "gap 7"]
    with pytest.raises(bus.Refused, match="not for a architect"):
        actions.command("land", me, {"agent": "x"}, lookup({}))


def in_process(monkeypatch):
    """Runs the CLI here, under this test's isolation, never as a process that would write the main checkout's tmp/."""
    from coordinator import cli

    def runner(words, env, timeout=None):
        out = io.StringIO()
        with monkeypatch.context() as m, redirect_stdout(out):
            for key, value in env.items():
                m.setenv(key, value)
            m.setattr(sys, "argv", ["coord", *words])
            try:
                cli.main()
            except SystemExit as e:
                if e.code not in (None, 0):
                    return subprocess.CompletedProcess(words, 1, out.getvalue(), str(e))
        return subprocess.CompletedProcess(words, 0, out.getvalue(), "")

    return runner


def test_a_coordinator_holds_its_effort_through_the_bus_mcp_tool(served, dirs, monkeypatch):  # noqa: F811
    monkeypatch.setattr(actions, "execute", in_process(monkeypatch))
    Effort.create("conv", "default")
    tokens = register(("coord-conv", "coordinator", "conv", "overwatch"))
    call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "hold", "arguments": {"reason": "bus first: p4"}}}
    code, reply = mcp(served, call, tokens["coord-conv"])
    assert code == 200 and not reply["result"]["isError"], reply
    assert Effort("conv").settings["hold"]["reason"] == "bus first: p4"
    call["params"] = {"name": "land", "arguments": {"agent": "x"}}
    result = mcp(served, call, tokens["coord-conv"])[1]["result"]
    assert result["isError"] and "not for a coordinator" in result["content"][0]["text"]
    listed = [t["name"] for t in mcp(served, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"})[1]["result"]["tools"]]
    assert "plan_handoff" in listed and "inbox" in listed
    assert json.loads(json.dumps(listed))


SAMPLES = {"string": "x", "integer": 3, "number": 1.5, "boolean": True, "list": ["a", "b"], "pairs": [["a", "b"]]}


@pytest.mark.parametrize("name", sorted(actions.ACTIONS))
def test_every_tool_runs_a_command_the_cli_takes(name):
    from coordinator import cli
    action = actions.ACTIONS[name]
    role = next(r for r in ("overwatch", "coordinator", "planner", "architect", "maintenance") if r in action.roles)
    full = {p.name: SAMPLES[p.type] for p in action.params}
    full.update({"report_set": {"state": "working"}, "harness": {"action": "close", "args": ["harness-x"]}, "quality": {"action": "post"}}.get(name, {}))
    words, _ = actions.command(name, caller(role, {"coordinator": "conv", "planner": "plan:x", "architect": "architect:"}.get(role, "")), full, lookup({"x": {}}))
    args = cli.parser().parse_args(words)
    assert callable(args.fn), words


def test_the_guard_sends_a_coordinator_to_the_mcp_tool_and_keeps_only_its_watcher(tmp_path, monkeypatch, capsys):
    import json as js
    from test_plans import load_guard
    guard = load_guard(monkeypatch, tmp_path)
    (tmp_path / "tmp" / "hooks").mkdir(parents=True)
    (tmp_path / "tmp" / "hooks" / "s1.role").write_text("coordinator")
    with_tools("coord-conv", "coordinator", "conv")

    def said(command):
        try:
            guard.guard({"session_id": "s1", "tool_name": "Bash", "tool_input": {"command": command}}, "coordinator")
        except SystemExit:
            pass
        out = capsys.readouterr().out
        return js.loads(out)["hookSpecificOutput"]["permissionDecisionReason"] if out else "allow"

    assert "mcp__bus__report_set" in said('mise run coord -- report set --state done --summary "x"')
    assert "mcp__bus__tell_overwatch" in said('mise run coord -- tell-overwatch "gap"')
    assert "use mcp__bus__tell (" in said("mise -C /r run coord -- tell conv-api hi")
    assert "use mcp__bus__hold (" in said('mise run coord -- --maintenance web hold "waiting"')
    assert said("mise run coord -- watch") == "allow" and said("git status") == "allow"
    assert said("mise run coord -- --maintenance web watch") == "allow"


def test_the_architect_shell_only_reads_and_every_action_is_its_mcp_tool(tmp_path, monkeypatch, capsys):
    import json as js
    from test_plans import load_guard
    guard = load_guard(monkeypatch, tmp_path)

    def said(command):
        try:
            guard.guard({"session_id": "s1", "tool_name": "Bash", "tool_input": {"command": command}}, "architect")
        except SystemExit:
            pass
        out = capsys.readouterr().out
        return js.loads(out)["hookSpecificOutput"]["permissionDecisionReason"] if out else "allow"

    with_tools("architect", "architect", "architect:")
    assert "use mcp__bus__architect_save (" in said('mise run coord -- architect save "gap 7"')
    assert "use mcp__bus__report_set (" in said("mise run coord -- --architect report set --state working --summary x")
    assert "use mcp__bus__doing (" in said('mise run coord -- doing "reading"')
    assert said("git log --oneline") == "allow" and "only reads" in said("rm DESIGN.md")


@pytest.mark.parametrize("role,agent_id,effort", [("coordinator", "coord-conv", "conv"), ("architect", "architect", "architect:"), ("planner", "planner-x", "plan:x")])
def test_a_session_without_a_working_bus_connection_keeps_the_coord_cli(role, agent_id, effort, tmp_path, monkeypatch, capsys):
    from test_plans import load_guard
    guard = load_guard(monkeypatch, tmp_path)
    (tmp_path / "tmp" / "hooks").mkdir(parents=True)
    (tmp_path / "tmp" / "hooks" / "s1.plan").write_text("x")

    def denied(command):
        try:
            guard.guard({"session_id": "s1", "tool_name": "Bash", "tool_input": {"command": command}}, role)
        except SystemExit:
            pass
        return bool(capsys.readouterr().out)

    hold = 'mise run coord -- hold "waiting"'
    # Unknown to the bus, or known without its MCP connection, or not the claimed current Session: never locked out.
    assert not denied(hold)
    with_tools(agent_id, role, effort, session="s0")
    assert not denied(hold) and denied("mise run coord -- hold x; rm -rf src")
    with_tools(agent_id, role, effort, session="s1")
    assert denied(hold)
    with_tools(agent_id, role, effort, session="s1", mcp=False)
    assert not denied(hold)
    # Connected before the stream existed: its tool list never changes, so it keeps the CLI until its next start.
    with_tools(agent_id, role, effort, session="s1", streamed=False)
    assert not denied(hold)


def test_only_a_session_that_opened_the_bus_stream_under_its_launch_token_is_held_to_the_tools(served):  # noqa: F811
    import http.client
    from coordinator import identity
    from test_identity import next_event
    tokens = register(("coord-conv", "coordinator", "conv", "overwatch"))
    assert not bus.call("agent.tools", session="s-coord-conv")
    conn = http.client.HTTPConnection("127.0.0.1", served, timeout=5)
    conn.request("GET", "/mcp", headers={"Accept": "text/event-stream", "Authorization": f"Bearer {tokens['coord-conv']}"})
    next_event(conn.getresponse())
    assert bus.call("agent.tools", session="s-coord-conv") and identity.has_tools("s-coord-conv")
    # A new launch issues a fresh token; until its Session opens the stream with it, the CLI stays.
    identity.launch("coord-conv", "coordinator", "conv", "overwatch")
    assert not bus.call("agent.tools", session="s-coord-conv")
    conn.close()


@pytest.mark.parametrize("command,syntax", [
    ('mise run coord -- --architect resolve q1 --answer "keep it; drop the rest"', False),
    ("mise run coord -- note q1 'a | b & c > d'", False),
    ('mise run coord -- note q1 "say \\"hi\\"; ok"', False),
    ("mise run coord -- hold x; rm -rf src", True),
    ("mise run coord -- hold x && rm -rf src", True),
    ("mise run coord -- hold x | tee f", True),
    ("mise run coord -- hold x > f", True),
    ('mise run coord -- hold "$(rm -rf src)"', True),
    ('mise run coord -- hold "`rm -rf src`"', True),
    ("mise run coord -- hold '$(only text)'", False),
    ("mise run coord -- hold x\nrm -rf src", True),
    ('mise run coord -- hold "unclosed; rm', True),
])
def test_the_guard_reads_quoted_arguments_as_text_not_shell_syntax(command, syntax, tmp_path, monkeypatch):
    from test_plans import load_guard
    assert load_guard(monkeypatch, tmp_path).shell_syntax(command) is syntax


def test_an_architect_without_the_stream_may_resolve_with_a_semicolon_in_its_answer(tmp_path, monkeypatch, capsys):
    from test_plans import load_guard
    guard = load_guard(monkeypatch, tmp_path)
    with_tools("architect", "architect", "architect:", session="s0")

    def denied(command):
        try:
            guard.guard({"session_id": "s1", "tool_name": "Bash", "tool_input": {"command": command}}, "architect")
        except SystemExit:
            pass
        return bool(capsys.readouterr().out)

    assert not denied('mise run coord -- --architect resolve q1 --answer "Yes; keep the Slot of one"')
    assert denied('mise run coord -- --architect resolve q1 --answer yes; rm DESIGN.md')
    assert not denied('grep -n "a;b|c" DESIGN.md') and denied("grep -n x DESIGN.md | head")


def test_the_screen_tool_is_for_leads_and_only_on_agents_they_lead():
    words, _ = actions.command("screen", caller("coordinator", "conv", "coord-conv"), {"agent": "conv-api"}, lookup({"conv-api": {"effort": "conv"}}))
    assert words == ["--effort", "conv", "screen", "conv-api"]
    with pytest.raises(actions.Refused, match="not an agent you lead"):
        actions.command("screen", caller("coordinator", "conv", "coord-conv"), {"agent": "x"}, lookup({"x": {"effort": "other", "lead": "y"}}))
    with pytest.raises(actions.Refused, match="not for a maintenance"):
        actions.command("screen", caller("maintenance", "maintenance:web"), {"agent": "x"}, lookup({"x": {}}))
