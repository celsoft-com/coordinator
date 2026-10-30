import json

import pytest

from coordinator import effort as effort_mod
from coordinator.effort import Effort, agent_name
from coordinator.watch import fmt, transitions


@pytest.fixture
def dirs(tmp_path, monkeypatch):
    archetypes = tmp_path / "archetypes"
    (archetypes / "default").mkdir(parents=True)
    (archetypes / "default" / "orders.md").write_text("orders")
    (archetypes / "default" / "policy.md").write_text("policy")
    monkeypatch.setattr(effort_mod, "EFFORTS", tmp_path / "efforts")
    monkeypatch.setattr(effort_mod, "ARCHETYPES", archetypes)
    return tmp_path


def test_agent_name_is_herdr_safe():
    assert agent_name("Big Effort", "My.Repo", "security") == "big-effort-my-repo-security"
    assert agent_name("9lives") == "a9lives"
    assert len(agent_name("x" * 50)) == 32


def test_transitions_report_attention_only():
    assert transitions({}, {"a": "working"}) == []
    assert transitions({"a": "working"}, {"a": "blocked"}) == [("a", "blocked", "working")]
    assert transitions({"a": "idle"}, {"a": "done"}) == []
    assert transitions({"a": "idle"}, {"a": "blocked"}) == [("a", "blocked", "idle")]
    assert transitions({"a": "idle"}, {}) == [("a", "gone", "idle")]


def test_fmt_quotes_only_when_needed():
    assert fmt(agent="a", said="two words", status="done") == 'agent=a said="two words" status=done'


def test_create_copies_archetype(dirs):
    e = Effort.create("demo", "default")
    assert (e.dir / "orders.md").read_text() == "orders"
    assert "only to this effort" in (e.dir / "CLAUDE.md").read_text()
    assert e.roster == {}
    assert e.settings["threshold"] == 0.85
    with pytest.raises(SystemExit):
        Effort.create("demo", "default")


def test_confidence_and_archetype_round_trip(dirs):
    e = Effort.create("demo", "default")
    e.enlist("demo-api", pane_id="w1:p1", repo="/r/api", mode="main", role="dev", kind="claude")
    e.add_precedent("naming", "q", "d", "d", True)
    e.add_precedent("naming", "q", "d", "other", False)
    assert e.confidence() == {"naming": {"seen": 2, "agreed": 1, "rate": 0.5}}

    e.save_archetype("api-team")
    lineup = json.loads((dirs / "archetypes" / "api-team" / "lineup.json").read_text())
    assert lineup == [{"name": "demo-api", "repo": "/r/api", "mode": "main", "role": "dev", "kind": "claude"}]

    fresh = Effort.create("next", "api-team")
    assert fresh.confidence()["naming"]["seen"] == 2
    assert fresh.read_json("lineup.json") == lineup


def test_discharge_ignores_unknown_agent(dirs):
    e = Effort.create("demo", "default")
    e.enlist("demo-api", pane_id="w1:p1")
    before = e.journal(100)
    roster_mtime = (e.dir / "roster.json").stat().st_mtime_ns
    e.discharge("nobody")
    assert e.journal(100) == before
    assert (e.dir / "roster.json").stat().st_mtime_ns == roster_mtime
    e.discharge("demo-api")
    assert e.roster == {}
    assert e.journal(1)[0]["event"] == "discharged"


def test_reload_hints():
    from coordinator.system import reload_hints

    assert reload_hints([".claude/skills/coordinate/SKILL.md", "src/coordinator/cli.py", ".claude/hooks/role"]) == [
        "re-read skills: coordinate",
        "restart watchers (scripts changed)",
        "hooks already live",
    ]
    assert reload_hints(["roles/security.md"]) == []


def test_release_puts_attached_tab_back(dirs, monkeypatch):
    import argparse
    from coordinator import cli, herdr
    e = Effort.create("demo", "default")
    origin = {"tab_id": "w2B:t2", "label": "cc/pages", "moved": False, "name": None}
    e.enlist("demo-pages", pane_id="w2B:p3", mode="attached", origin=origin)
    calls = []
    monkeypatch.setattr(herdr, "agent_by_pane", lambda p: {"pane_id": p})
    monkeypatch.setattr(herdr, "restore", lambda p, o: calls.append(("restore", p, o)) or p)
    monkeypatch.setattr(herdr, "call", lambda *a: calls.append(a) or {})
    monkeypatch.setattr(herdr, "panel_name", lambda p: "platform-conversion · cc/pages")
    cli.cmd_release(argparse.Namespace(effort="demo", agent="demo-pages"))
    assert calls == [("restore", "w2B:p3", origin), ("agent", "rename", "w2B:p3", "--clear")]
    assert e.roster == {}
