import importlib.util
import json
import subprocess

import pytest

from coordinator import contract
from coordinator.effort import ROOT

SECRETS = ".env.secrets"
TOOLS = f"""
[[tool]]
name = "present"
check = "true"

[[tool]]
name = "absent"
check = "false"

[[secret]]
name = "API_KEY"
file = "{SECRETS}"
"""
MET = TOOLS.replace('check = "false"', 'check = "true"')


@pytest.fixture
def root(tmp_path):
    (tmp_path / "tools.toml").write_text(TOOLS)
    return tmp_path


def test_missing_names_failed_checks_and_an_unset_secret(root):
    assert [r["name"] for r in contract.missing(root)] == ["absent", "API_KEY"]


@pytest.mark.parametrize("text,ok", [
    ("API_KEY=sk-1\n", True), ("export API_KEY='sk-1'\n", True), ('API_KEY="sk 1"\n', True),
    ("API_KEY=\n", False), ("API_KEY=''\n", False), ("OTHER_API_KEY=x\n", False), ("# API_KEY=x\n", False),
    ("API_KEY=x\nAPI_KEY=\n", False),
])
def test_a_secret_counts_only_as_a_non_empty_assignment(root, text, ok):
    (root / SECRETS).write_text(text)
    assert contract.secret_set(root / SECRETS, "API_KEY") is ok


def test_the_description_names_each_gap_and_never_a_secret_value(root):
    (root / SECRETS).write_text("API_KEY=\nOTHER=sk-secret\n")
    text = contract.describe(contract.missing(root), root)
    assert "tool `absent`" in text and "check with `false`" in text and "secret `API_KEY`" in text
    assert "sk-secret" not in text and "`present`" not in text


def test_the_committed_contract_lists_the_tools_and_the_openrouter_key():
    reqs = contract.requirements(ROOT)
    assert [r["name"] for r in reqs if r["kind"] == "tool"] == ["mise", "herdr", "claude", "git", "gh", "tailscale"]
    assert [(r["name"], r["file"]) for r in reqs if r["kind"] == "secret"] == [("OPENROUTER_API_KEY", SECRETS)]
    assert "OPENROUTER_API_KEY" in (ROOT / "secrets.tmpl").read_text()


def load_guard(monkeypatch, root):
    spec = importlib.util.spec_from_file_location("guard", ROOT / ".claude" / "hooks" / "guard.py")
    guard = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(guard)
    monkeypatch.setattr(guard, "ROOT", root)
    return guard


def call(guard, capsys, mode, who, tool="Read"):
    try:
        getattr(guard, mode)({"session_id": "s1", "tool_name": tool, "tool_input": {}}, who)
    except SystemExit:
        pass
    return capsys.readouterr().out


def test_the_overwatcher_is_refused_every_tool_until_a_recheck_finds_everything(root, monkeypatch, capsys):
    guard = load_guard(monkeypatch, root)
    start = call(guard, capsys, "contract_start", "overwatch")
    assert "tool `absent`" in start and "secret `API_KEY`" in start
    for tool in ("Read", "Bash", "Agent", "mcp__x__y"):
        out = json.loads(call(guard, capsys, "contract", "overwatch", tool))["hookSpecificOutput"]
        assert out["permissionDecision"] == "deny" and "tool `absent`" in out["permissionDecisionReason"]
    (root / "tools.toml").write_text(MET)
    (root / SECRETS).write_text("API_KEY=set\n")
    assert call(guard, capsys, "contract", "overwatch") == ""
    (root / "tools.toml").write_text(TOOLS)
    assert call(guard, capsys, "contract", "overwatch") == "", "once met, calls pass without rechecking until the next start"
    assert "tool `absent`" in call(guard, capsys, "contract_start", "overwatch")


def test_a_new_entry_is_enforced_with_no_code_change(root, monkeypatch, capsys):
    guard = load_guard(monkeypatch, root)
    (root / SECRETS).write_text("API_KEY=set\n")
    (root / "tools.toml").write_text(MET + '\n[[tool]]\nname = "newtool"\ncheck = "command -v no-such-tool-xyz"\n')
    assert "tool `newtool`" in call(guard, capsys, "contract_start", "overwatch")


@pytest.mark.parametrize("who", ["coordinator", "planner"])
def test_other_roles_are_not_bound_by_the_contract(root, monkeypatch, capsys, who):
    guard = load_guard(monkeypatch, root)
    assert call(guard, capsys, "contract_start", who) == "" and call(guard, capsys, "contract", who) == ""


def test_the_guard_refuses_when_run_as_a_hook(root):
    hooks = root / "tmp" / "hooks"
    hooks.mkdir(parents=True)
    (hooks / "s1.role").write_text("overwatch\n")
    guard = root / ".claude" / "hooks" / "guard.py"
    guard.parent.mkdir(parents=True)
    guard.write_text((ROOT / ".claude/hooks/guard.py").read_text().replace('Path(__file__).resolve().parents[2] / "src"', repr(str(ROOT / "src"))))
    out = subprocess.run(["python3", str(guard), "contract"], input=json.dumps({"session_id": "s1", "tool_name": "Read"}),
                         capture_output=True, text=True, check=True).stdout
    assert json.loads(out)["hookSpecificOutput"]["permissionDecision"] == "deny"


def test_the_settings_send_every_tool_call_through_the_contract():
    pre = json.loads((ROOT / ".claude/settings.json").read_text())["hooks"]["PreToolUse"]
    assert any(e["matcher"] == "*" and e["hooks"][0]["command"].endswith("guard.py contract") for e in pre)
