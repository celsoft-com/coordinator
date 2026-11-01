import json
import os
import threading

import pytest

from coordinator import bus, busserver, identity, recall
from coordinator.effort import Effort

from test_core import dirs  # noqa: F401


def launched(agent_id="conv-api", role="repo", effort="conv", lead="coord-conv"):
    return identity.launch(agent_id, role, effort, lead, pane="w2:p1", cwd="/r/api")


def test_an_id_never_changes_role_or_effort():
    first = launched()
    again = launched()
    assert first["token"] != again["token"]
    with pytest.raises(bus.Refused, match="never changes role or Effort"):
        identity.launch("conv-api", "review", "conv", None)
    assert bus.call("agent.get", id="conv-api")["lead"] == "coord-conv"


def test_every_call_is_tied_to_the_agent_whose_token_it_carries(monkeypatch):
    me = launched()
    monkeypatch.setenv("COORD_AGENT_TOKEN", me["token"])
    assert bus.call("whoami")["id"] == "conv-api"
    monkeypatch.setenv("COORD_AGENT_TOKEN", "forged")
    with pytest.raises(bus.Refused, match="no agent the bus launched"):
        bus.call("where")
    monkeypatch.delenv("COORD_AGENT_TOKEN")
    with pytest.raises(bus.Refused, match="no agent identity"):
        bus.call("whoami")


def test_a_new_session_may_claim_the_id_but_a_replaced_one_never_again():
    launched()
    assert identity.claim("conv-api", "s1")["claimed"]
    assert identity.claim("conv-api", "s1")["claimed"] is False
    assert identity.claim("conv-api", "s2")["replaced"] == ["s1"]
    assert "may not claim it again" in identity.claim("conv-api", "s1")["refused"]
    assert identity.check("s2") is None and "was replaced" in identity.check("s1")
    agent = bus.call("agent.get", id="conv-api")
    assert agent["session"] == "s2" and [s["id"] for s in agent["sessions"]] == ["s1", "s2"] and len(agent["conflicts"]) == 1
    assert "tokens" not in agent


def test_a_missing_bus_refuses_nothing(tmp_path, monkeypatch):
    main = tmp_path / "main"
    work = tmp_path / "work"
    (main / ".git" / "worktrees" / "w").mkdir(parents=True)
    work.mkdir()
    (work / ".git").write_text(f"gitdir: {main / '.git' / 'worktrees' / 'w'}\n")
    monkeypatch.setattr(bus, "ROOT", work)
    monkeypatch.setattr(bus, "_bus", bus.Local(main / "tmp" / "bus" / "state.json"))
    assert identity.check("s1") is None and not (main / "tmp").exists()


def test_a_spawned_agents_settings_carry_its_identity_and_hooks(dirs):  # noqa: F811
    effort = Effort.create("conv", "default")
    me = identity.launch("conv-api", "repo", effort.token, identity.lead_of(effort))
    path = recall.settings_file(effort, "conv-api", "repo", me["env"])
    settings = json.loads(path.read_text())
    assert settings["env"] == {"COORD_AGENT_ID": "conv-api", "COORD_AGENT_TOKEN": me["token"]}
    assert "coordinator.identity guard" in json.dumps(settings["hooks"]["PreToolUse"])
    assert "coordinator.identity claim" in json.dumps(settings["hooks"]["SessionStart"])
    mcp = json.loads(open(me["args"][1]).read())["mcpServers"]["bus"]
    assert mcp["headers"]["Authorization"] == f"Bearer {me['token']}" and mcp["url"].endswith(":8788/mcp")
    assert oct(os.stat(path).st_mode & 0o777) == "0o600" and oct(os.stat(me["args"][1]).st_mode & 0o777) == "0o600"
    assert bus.call("agent.get", id="conv-api")["lead"] == "coord-conv"
    assert identity.lead_of(Effort.maintenance("bus")) == "maintainer" and identity.lead_of(Effort.harness()) == "overwatch"


def test_the_role_hook_gives_the_overwatcher_its_id_and_token(tmp_path):
    from test_hook import run_role_hook

    _, out = run_role_hook(tmp_path, "s-ow")
    assert "Your agent ID on the bus is overwatch." in out
    env = (tmp_path / "env").read_text()
    token = env.split("COORD_AGENT_TOKEN=")[1].split()[0]
    assert "COORD_AGENT_ID=overwatch" in env and bus.call("whoami", auth=(token, None))["session"] == "s-ow"


@pytest.fixture
def served(monkeypatch):
    server = busserver.make(0)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_address[1]
    server.shutdown()


def mcp(port, message, token=None):
    import urllib.error
    import urllib.request
    headers = {"Content-Type": "application/json", **({"Authorization": f"Bearer {token}"} if token else {})}
    request = urllib.request.Request(f"http://127.0.0.1:{port}/mcp", data=json.dumps(message).encode(), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(request) as r:
            return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"null")


def test_agents_reach_the_bus_through_its_mcp_tools_as_themselves(served):
    me = launched()
    identity.claim("conv-api", "s1")
    # A Session connects and lists tools before its token is written; only a tool call needs it.
    assert mcp(served, {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}})[0] == 200
    assert mcp(served, {"jsonrpc": "2.0", "id": 9, "method": "tools/list"})[0] == 200
    assert mcp(served, {"jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": {"name": "whoami", "arguments": {}}})[0] == 401
    code, reply = mcp(served, {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}, me["token"])
    assert code == 200 and reply["result"]["capabilities"] == {"tools": {}}
    assert mcp(served, {"jsonrpc": "2.0", "method": "notifications/initialized"}, me["token"])[0] == 202
    names = [t["name"] for t in mcp(served, {"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, me["token"])[1]["result"]["tools"]]
    assert {"whoami", "where"} <= set(names)
    result = mcp(served, {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "whoami", "arguments": {}}}, me["token"])[1]["result"]
    assert not result["isError"] and json.loads(result["content"][0]["text"])["session"] == "s1"
    # An unknown token is a 401 too, so Claude Code re-runs the headersHelper for the Session's newest token.
    assert mcp(served, {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "where", "arguments": {}}}, "forged")[0] == 401


def test_a_replaced_session_is_refused_on_the_bus_server(served):
    me = launched()
    identity.claim("conv-api", "s1")
    identity.claim("conv-api", "s2")
    remote = bus.Remote(served)
    assert remote.call("whoami", auth=(me["token"], "s2"))["id"] == "conv-api"
    with pytest.raises(bus.Refused, match="was replaced"):
        remote.call("whoami", auth=(me["token"], "s1"))


@pytest.mark.parametrize("command,refused", [
    ("herdr agent prompt w2:p1 'please rebase'", True),
    ("herdr pane send-text w2:p1 hello", True),
    ("cd /x && herdr agent send-keys conv-api Enter", True),
    ("tmux send-keys -t 1 hi Enter", True),
    ("herdr agent list", False),
    ("mise run coord -- send coord-conv 'PR is up'", False),
])
def test_typing_into_a_pane_is_messaging_outside_the_bus_and_refused(command, refused):
    why = identity.refusal({"tool_name": "Bash", "tool_input": {"command": command}, "session_id": "s-x"})
    assert (why == identity.OUTSIDE_BUS) is refused


def test_the_guard_refuses_a_spawned_agents_typed_message(monkeypatch, capsys):
    import io
    import sys
    event = {"tool_name": "Bash", "tool_input": {"command": "herdr agent prompt coord-conv hi"}, "session_id": "s1"}
    monkeypatch.setattr(sys, "argv", ["identity", "guard"])
    monkeypatch.setattr(sys, "stdin", io.StringIO(json.dumps(event)))
    identity.main()
    out = json.loads(capsys.readouterr().out)["hookSpecificOutput"]
    assert out["permissionDecision"] == "deny" and "through the bus" in out["permissionDecisionReason"]
