import json

import pytest

from coordinator import agent_types
from coordinator.agent_types import AgentType, BadType
from coordinator.launch import Request, prepare


def test_an_agent_type_is_parsed_from_its_front_matter():
    kind = agent_types.parse("x", '+++\ndescription = "d"\nmodel = "sonnet"\nfiles = ["~/a"]\n+++\nBe good.\n')
    assert (kind.description, kind.model, kind.files, kind.prompt) == ("d", "sonnet", ("~/a",), "Be good.")


@pytest.mark.parametrize("text, why", [
    ('+++\ndescription = "d"\nrole = "boss"\n+++\n', "role: Extra inputs are not permitted"),
    ("+++\n+++\n", "description: Field required"),
    ('+++\ndescription = "d"\npermission_mode = "yolo"\n+++\n', "permission_mode"),
    ('+++\ndescription = "d"\nname = "y"\n+++\n', "name comes from the file"),
    ("no front matter", "starts with"),
])
def test_a_bad_agent_type_says_why(text, why):
    with pytest.raises(BadType, match=why):
        agent_types.parse("x", text)


def test_the_repo_agent_types_all_load():
    assert "free" in agent_types.load()


def test_a_launch_runs_exactly_the_agent_type(tmp_path):
    kind = AgentType(name="t", description="d", prompt="Body.", model="sonnet", permission_mode="auto", settings={"env": {"A": "1"}},
                     mcp={"other": {"command": "x"}})
    launch = prepare(kind, Request("1111-uuid", "fix-login", "tok", "http://127.0.0.1:9", tmp_path, "do it", "sean", "The bus catalog."))
    argv = launch.argv
    assert argv[0] == "claude" and argv[-3:] == ["--name", "fix-login", "do it"] and argv[argv.index("--session-id") + 1] == "1111-uuid"
    for flag, value in (("--model", "sonnet"), ("--permission-mode", "auto")):
        assert argv[argv.index(flag) + 1] == value
    assert "--strict-mcp-config" in argv and "--remote-control" not in argv
    mcp = json.loads((launch.folder / "mcp.json").read_text())["mcpServers"]
    assert set(mcp) == {"bus", "other"} and mcp["bus"]["env"]["COORD_TOKEN"] == "tok"
    assert json.loads((launch.folder / "settings.json").read_text())["env"] == {"A": "1"}
    prompt = (launch.folder / "prompt.md").read_text()
    assert prompt.startswith("Body.") and "started by sean" in prompt and "You are fix-login (Session 1111-uuid)" in prompt and prompt.endswith("The bus catalog.")
    assert json.loads((launch.folder / "launch.json").read_text()) == argv


def test_a_launch_loads_no_user_settings_and_this_checkouts_skills(tmp_path):
    from coordinator import paths
    launch = prepare(AgentType(name="t", description="d"), Request("1111-uuid", "k", "tok", "http://x", tmp_path, None, None, ""))
    argv = launch.argv
    assert argv[argv.index("--setting-sources") + 1] == "project,local"
    assert argv[argv.index("--plugin-dir") + 1] == str(paths.ROOT / "harness")
    assert (paths.ROOT / "harness" / ".claude-plugin" / "plugin.json").exists()


def test_herdrs_hooks_are_read_as_installed_and_given_to_every_agent(tmp_path, monkeypatch):
    from coordinator.herdr import integration
    from coordinator import launch as launch_mod
    user = tmp_path / "settings.json"
    herdr_group = {"matcher": "^(startup|resume)$", "hooks": [{"type": "command", "command": "bash ~/.claude/hooks/herdr-agent-state.sh session"}]}
    user.write_text(json.dumps({"hooks": {"SessionStart": [herdr_group, {"hooks": [{"type": "command", "command": "style.sh"}]}],
                                          "Stop": [{"hooks": [{"type": "command", "command": "other.sh"}]}]}}))
    assert integration.claude_hooks(user) == {"SessionStart": [herdr_group]}
    monkeypatch.setattr(launch_mod, "claude_hooks", lambda: integration.claude_hooks(user))
    kind = AgentType(name="t", description="d", settings={"hooks": {"SessionStart": [{"hooks": [{"type": "command", "command": "mine.sh"}]}]}, "env": {"A": "1"}})
    written = json.loads((prepare(kind, Request("1111-uuid", "k", "tok", "http://x", tmp_path, None, None, "")).folder / "settings.json").read_text())
    assert written["env"] == {"A": "1"}
    assert [g["hooks"][0]["command"] for g in written["hooks"]["SessionStart"]] == ["mine.sh", "bash ~/.claude/hooks/herdr-agent-state.sh session"]
    assert integration.claude_hooks(tmp_path / "missing.json") == {}
