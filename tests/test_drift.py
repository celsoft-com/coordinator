import argparse
import json
import subprocess
from pathlib import Path

import pytest

from coordinator import cli, drift, install
from coordinator.effort import Effort
from test_install import repo  # noqa: F401


def skill(path: Path, name: str) -> Path:
    path.mkdir(parents=True)
    (path / "SKILL.md").write_text(f"---\nname: {name}\ndescription: x\n---\n")
    return path


@pytest.fixture
def mac(repo, monkeypatch):  # noqa: F811
    # A home as a Mac has it after a Landing, plus things the manifest never placed.
    install.run(root=repo.root)
    agents = install.expand("~/.agents/skills")
    claude = install.expand("~/.claude/skills")
    skill(agents / "stray", "stray")
    (claude / "stray").symlink_to("../../.agents/skills/stray")
    skill(claude / "homemade", "homemade")
    skill(agents / "anatomy", "anatomy")
    (claude / "synced" / "abc").mkdir(parents=True)
    (claude / ".trash").mkdir()
    lock = install.expand("~/.agents/.skill-lock.json")
    lock.write_text(json.dumps({"version": 3, "skills": {"stray": {"source": "x/y"}, "anatomy": {"source": "a/b"}}}))
    plugins = install.expand("~/.claude/plugins/installed_plugins.json")
    plugins.parent.mkdir(parents=True)
    plugins.write_text(json.dumps({"version": 2, "plugins": {
        "widgetco@widgetco-skills": [{"scope": "managed", "installPath": "/c/widgetco"}],
        "seanodell-personal@seanodell-personal": [{"scope": "user", "installPath": "/c/personal"}],
        "orgthing@org": [{"scope": "managed", "installPath": "/c/org"}],
        "shiny@market": [{"scope": "user", "installPath": "/c/shiny"}],
    }}))
    calls = []
    monkeypatch.setattr(drift, "plugin_uninstall", lambda pid: calls.append(pid) or subprocess.CompletedProcess([], 0, "", ""))
    repo.uninstalled = calls
    return repo


def test_the_scan_finds_only_what_the_manifest_did_not_place_and_no_exception_names(mac):
    found = {(f["kind"], f["name"]): f for f in drift.scan(mac.root)}
    assert set(found) == {("skill", "homemade"), ("skill", "stray"), ("plugin", "shiny@market")}
    assert found[("skill", "stray")]["paths"] == [str(install.expand("~/.claude/skills/stray")), str(install.expand("~/.agents/skills/stray"))]


def test_a_check_resets_drift_and_asks_once_per_new_item(mac):
    link = install.expand("~/.claude/skills/plan")
    link.unlink()
    link.symlink_to("/elsewhere")
    result = drift.check(mac.root)
    assert result["reset"]["drift"] == ["skill-plan"] and Path(link.readlink()) == mac.root / "harness/skills/plan"
    page = Effort.harness()
    assert [d["name"] for d in result["decisions"]] == ["homemade", "stray", "shiny@market"]
    item = page.pending[result["decisions"][0]["id"]]
    assert item["choices"] == ["Adopt", "Allow", "Remove"] and "homemade" in item["context"] and item["found"]["kind"] == "skill"
    assert "found this skill there although install.toml does not place it" in item["background"]
    events = [j["event"] for j in page.journal(50)]
    assert events.count("drift-found") == 3 and "drift-reset" in events
    again = drift.check(mac.root)
    assert again["decisions"] == [] and sorted(again["already_open"]) == ["homemade", "shiny@market", "stray"]


def answer(page: Effort, name: str, text: str) -> str:
    pid = next(p for p, i in page.pending.items() if i["found"]["name"] == name)
    page.add_to_thread(pid, "sean", text)
    return pid


def test_settling_removes_now_and_gathers_adopt_and_allow_for_the_harness_agent(mac):
    drift.check(mac.root)
    page = Effort.harness()
    removed = answer(page, "stray", "Remove")
    answer(page, "shiny@market", "remove")
    adopt = answer(page, "homemade", "Adopt")
    result = drift.settle(page)
    assert result["removed"] == ["stray", "shiny@market"] and mac.uninstalled == ["shiny@market"]
    assert not install.expand("~/.claude/skills/stray").exists() and not install.expand("~/.agents/skills/stray").exists()
    lock = json.loads(install.expand("~/.agents/.skill-lock.json").read_text())["skills"]
    assert "stray" not in lock and "anatomy" in lock and install.expand("~/.agents/skills/anatomy").is_dir()
    assert removed not in page.pending and page.resolved(5)[0]["outcome"].startswith("removed:")
    assert result["handoff"] == [adopt] and "Adopt skill `homemade`" in result["task"] and "symlink item" in result["task"]
    assert install.expand("~/.claude/skills/homemade").is_dir(), "adopting changes the repo, so nothing on disk moves yet"


def test_a_free_text_answer_waits_for_the_overwatcher(mac):
    drift.check(mac.root)
    page = Effort.harness()
    pid = answer(page, "homemade", "what is this?")
    result = drift.settle(page)
    assert result["unclear"] == [{"id": pid, "answer": "what is this?"}] and pid in page.pending and not result["task"]


def test_settle_hands_adopt_and_allow_to_one_harness_agent(mac, monkeypatch, capsys):
    drift.check(mac.root)
    page = Effort.harness()
    adopt, allow = answer(page, "homemade", "Adopt"), answer(page, "shiny@market", "Allow")
    started = []
    monkeypatch.setattr(cli, "main_checkout_only", lambda what: None)
    monkeypatch.setattr(cli, "live_harness", lambda: [])
    monkeypatch.setattr(cli, "start_harness", lambda slug, task: started.append((slug, task)))
    cli.cmd_harness_settle(argparse.Namespace())
    out = json.loads(capsys.readouterr().out)
    (slug, task), = started
    assert out["started"] == f"harness-{slug}" and slug.startswith("drift-") and "Allow plugin `shiny@market`" in task and "Adopt skill `homemade`" in task
    assert adopt not in page.pending and allow not in page.pending and page.resolved(2)[0]["outcome"] == f"handed to harness-{slug}"


def test_settle_waits_while_a_harness_agent_runs(mac, monkeypatch, capsys):
    drift.check(mac.root)
    page = Effort.harness()
    pid = answer(page, "homemade", "Adopt")
    monkeypatch.setattr(cli, "main_checkout_only", lambda what: None)
    monkeypatch.setattr(cli, "live_harness", lambda: ["harness-x"])
    monkeypatch.setattr(cli, "start_harness", lambda slug, task: pytest.fail("started a second Harness Agent"))
    cli.cmd_harness_settle(argparse.Namespace())
    assert "harness-x is running" in json.loads(capsys.readouterr().out)["waiting"] and pid in page.pending


def test_the_exceptions_file_holds_seans_left_alone_list():
    allowed = drift.exceptions(Path(__file__).resolve().parents[1])
    assert allowed["skills"]["names"] == ["anatomy", "find-skills", "gh-axi", "gh-stack", "pages-api", "widgetco-facts",
                                          "widgetco-onboard-member", "widgetco-onboarding-engineer", "synced"]
    assert allowed["plugins"] == {"names": ["widgetco@widgetco-skills", "seanodell-personal@seanodell-personal"], "scopes": ["managed"]}
