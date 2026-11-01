import argparse
import json
import subprocess
from pathlib import Path

import pytest

from coordinator import agents, cli, ending, herdr, messages, system, web
from coordinator.effort import HARNESS_TOKEN, Effort
from test_core import dirs  # noqa: F401
from test_page import live, snap


@pytest.fixture
def page(dirs, monkeypatch):  # noqa: F811
    state = {"live": []}
    monkeypatch.setattr(herdr, "snapshot", lambda: snap(*state["live"]))
    monkeypatch.setattr(herdr, "space_names", lambda s: {})
    monkeypatch.setattr(herdr, "agent_by_pane", lambda p: next((a for a in state["live"] if a["pane_id"] == p), None))
    monkeypatch.setattr(system, "overwatch_pane", lambda s: None)
    monkeypatch.setattr(web, "tailscale_name", lambda: None)
    return state


def harness_page() -> dict:
    return next(e for e in web.overview() if e["kind"] == "harness")


def test_the_harness_page_is_there_before_any_harness_agent_runs(page):
    e = harness_page()
    assert e["slug"] == "harness" and e["coordinator"] == web.NO_AGENT and e["agents"] == [] and e["form"] == HARNESS_TOKEN
    html = web.render(web.overview(), "csrf")
    side = html[html.index("<aside"):html.index("</aside>")]
    assert side.index("Maintenance") < side.index("Harness") < side.index('href="#b-h-harness"') and 'id="b-h-harness"' in html
    assert "Harness Agent" in html and "Skills and config, changed or audited by the Harness Agent" in html


def test_the_harness_page_shows_its_agent_chip_report_hold_decisions_and_activity(page, capsys):
    work = Effort.harness()
    work.enlist("harness-skills", pane_id="w5:p1", cwd="/wt", role="harness", session="s-h")
    page["live"] = [live("w5:p1", "working", "s-h", "/wt")]
    flag = argparse.Namespace(effort=HARNESS_TOKEN, link=None, fact=None, drop=None)
    cli.cmd_report_set(argparse.Namespace(**vars(flag), state="working", summary="Adding the serve skill.", short="Adding serve"))
    e = harness_page()
    assert e["coordinator"] == "working" and [a["name"] for a in e["agents"]] == ["harness-skills"]
    assert web.chip_text(e["coordinator"], web.reported(e)) == "working: Adding serve"
    cli.cmd_hold(argparse.Namespace(effort=HARNESS_TOKEN, reason="waiting for Sean on the plugin", clear=False))
    work.add_pending(agent="harness-skills", repo="coordinator", context="Adopt the personal plugin?", choices=["Adopt", "Remove"], thread=[])
    capsys.readouterr()
    e = harness_page()
    assert e["hold"].startswith("waiting") and web.chip_text(e["coordinator"], web.reported(e)) == "working: Waiting on Sean"
    html = web._effort_view(e, "csrf")
    assert "Adopt the personal plugin?" in html and f'name="effort" value="{HARNESS_TOKEN}"' in html
    assert "Status Report" in html and "Hold by the Harness Agent" in html and "Adding the serve skill." in html
    assert any("Hold" in text for _, text in e["activity"])


def test_seans_answer_goes_straight_to_the_running_harness_agent(page, monkeypatch):
    Effort.create("harness", "default")  # an Effort that happens to share the name stays separate
    work = Effort.harness()
    work.enlist("harness-skills", pane_id="w5:p1", cwd="/wt", role="harness", session="s-h")
    work.add_pending(agent="harness-skills", repo="coordinator", context="Adopt the personal plugin?", choices=["Adopt", "Remove"], thread=[])
    sent = []
    monkeypatch.setattr(messages, "send", lambda to, text, sean=False: sent.append((to, text)) or {"sent": 1, "to": to})
    assert web.page_effort(HARNESS_TOKEN).dir == work.dir and web.page_effort("harness").dir == Effort("harness").dir
    assert web.answer(HARNESS_TOKEN, "q1", "Adopt") == "no Harness Agent running; it will see the answer on the Harness page when one starts"
    page["live"] = [live("w5:p1", "idle", "s-h", "/wt")]
    web.answer(HARNESS_TOKEN, "q1", "Adopt it")
    assert sent == [("harness-skills", sent[0][1])] and sent[0][1].startswith("WEB>HARNESS: q1: Adopt it")
    assert [m["text"] for m in work.pending["q1"]["thread"]] == ["Adopt", "Adopt it"]
    assert not Effort("harness").pending


from coordinator import harness, launch, recall  # noqa: E402
from coordinator.effort import ROOT  # noqa: E402
from test_plans import load_guard  # noqa: E402
from test_workers import mac  # noqa: E402,F401


def test_the_harness_agent_is_a_role_in_the_agent_table():
    assert launch.expected("harness") == {"role": "harness", "model": "opus", "remote_control": None}
    assert launch.role_of({"role": "harness"}) == "harness"


def test_its_settings_mark_it_for_the_guard_even_after_a_resume(dirs):  # noqa: F811
    path = recall.settings_file(Effort.harness(), "harness-skills", "harness")
    assert json.loads(path.read_text())["env"] == {"COORD_ROLE": "harness"}
    assert json.loads(recall.settings_file(Effort.harness(), "other", "maintenance").read_text())["env"] == {}


def test_the_overwatcher_starts_one_harness_agent_at_a_time_with_its_task(mac, monkeypatch, capsys):  # noqa: F811
    cli.cmd_harness_start(argparse.Namespace(slug="Add Serve", task=["add", "the", "serve", "skill"]))
    work = Effort.harness()
    member = work.roster["harness-add-serve"]
    assert mac["started"] == [("harness-add-serve", "harness")] and member["role"] == "harness" and member["mode"] == "worktree:harness/add-serve"
    # The brief and the Task arrive as one message, so the agent never asks for work that has not reached it yet.
    assert len(mac["prompts"]) == 1 and "Harness Agent" in mac["prompts"][0]
    assert "Your Task from the Overwatcher: add the serve skill" in mac["prompts"][0] and "`mcp__bus__report_set`" in mac["prompts"][0]
    assert member["brief"] == "roles/harness.md"
    with pytest.raises(SystemExit, match="already running \\(harness-add-serve\\)"):
        cli.cmd_harness_audit(argparse.Namespace())


def test_an_audit_reuses_the_audit_checks_and_its_findings_are_kept_on_close(mac, tmp_path, monkeypatch, capsys):  # noqa: F811
    monkeypatch.setattr(harness, "audit_slug", lambda now=None: "audit-20261031-1500")
    cli.cmd_harness_audit(argparse.Namespace())
    assert len(mac["prompts"]) == 1 and "roles/harness-audit.md" in mac["prompts"][0] and "tmp/harness-audit.md" in mac["prompts"][0]
    work = Effort.harness()
    worktree = Path(work.roster["harness-audit-20261031-1500"]["cwd"])
    (worktree / "tmp").mkdir(parents=True)
    (worktree / "tmp" / "harness-audit.md").write_text("# Harness audit\nfindings\n")
    monkeypatch.setattr(ending, "exit_session", lambda pane, *a: mac["live"].discard(pane) or "exited")
    capsys.readouterr()
    cli.cmd_harness_close(argparse.Namespace(agent="harness-audit-20261031-1500"))
    result = json.loads(capsys.readouterr().out)
    assert harness.latest_audit().read_text() == "# Harness audit\nfindings\n" and result["audit"] == str(harness.latest_audit())
    assert result["retired"]["exited"] and not work.roster and ("worktree", "remove", "--workspace", "w9", "--force") in mac["calls"]


def test_landing_a_harness_agent_retires_it(mac, monkeypatch, capsys):  # noqa: F811
    cli.cmd_harness_start(argparse.Namespace(slug="x", task=["t"]))
    monkeypatch.setattr(system, "git", lambda cwd, *args: "main" if args[0] == "branch" else "harness/skills/x/SKILL.md")
    monkeypatch.setattr(system, "land", lambda cwd, since=None, head=None: {"changed": [], "commits": []})
    monkeypatch.setattr(ending, "exit_session", lambda pane, *a: mac["live"].discard(pane) or "exited")
    capsys.readouterr()
    cli.cmd_land(argparse.Namespace(effort=HARNESS_TOKEN, agent="harness-x", head="abc"))
    assert json.loads(capsys.readouterr().out)["retired"]["exited"] and not Effort.harness().roster


def verdict(guard, capsys, tool, **tool_input):
    try:
        guard.guard({"session_id": "s1", "tool_name": tool, "tool_input": tool_input}, guard.role({"session_id": "s1"}))
    except SystemExit:
        pass
    return "deny" if capsys.readouterr().out else "allow"


def test_the_guard_lets_the_harness_agent_edit_only_harness_files(tmp_path, monkeypatch, capsys):
    guard = load_guard(monkeypatch, tmp_path)
    assert guard.role({"session_id": "s1"}) == "dev"
    monkeypatch.setenv("COORD_ROLE", "harness")
    assert guard.role({"session_id": "s1"}) == "harness"
    for path in ("harness/skills/serve/SKILL.md", "install.toml", "tests/test_install.py", "tests/test_skills.py", "CLAUDE.md", "roles/harness.md", "tmp/harness-audit.md"):
        assert verdict(guard, capsys, "Write", file_path=str(tmp_path / path)) == "allow", path
    for path in ("src/coordinator/install.py", "tests/test_core.py", ".claude/hooks/guard.py", "roles/maintainer.md", "../elsewhere/harness/x"):
        assert verdict(guard, capsys, "Edit", file_path=str(tmp_path / path)) == "deny", path
    for cmd in ("mise run test", "git commit -m x", "mise run coord -- install --check", "mise -C /r run coord -- --harness report set --state working"):
        assert verdict(guard, capsys, "Bash", command=cmd) == "allow", cmd
    for cmd in ("git push", "mise run coord -- install", "launchctl list", "npx -y skills add x", "chezmoi apply"):
        assert verdict(guard, capsys, "Bash", command=cmd) == "deny", cmd


def test_the_briefs_carry_the_effort_rules_and_no_dashes():
    brief = (ROOT / "roles/harness.md").read_text()
    for rule in ("Install Manifest", "common-skills", "Dotfiles hold tools only", "own hook entries", "Never install for real", "roles/harness-audit.md"):
        assert rule in brief, rule
    audit = (ROOT / "roles/harness-audit.md").read_text()
    assert "Outside dependencies" in audit and "Manifest gaps" in audit and "tmp/harness-audit.md" in audit
    for text in (brief, audit):
        assert "\u2014" not in text and "\u2013" not in text


def test_the_guard_and_landing_agree_on_the_harness_paths(tmp_path, monkeypatch):
    assert load_guard(monkeypatch, tmp_path).HARNESS_PATHS == harness.PATHS
    assert harness.outside(["harness/skills/x/SKILL.md", "install.toml", "tests/data/p.plist", "CLAUDE.md", "src/coordinator/cli.py", "tests/test_core.py", "harnessx"]) == [
        "src/coordinator/cli.py", "tests/test_core.py", "harnessx"]


def git(cwd, *args):
    return subprocess.run(["git", "-C", str(cwd), "-c", "user.email=a@b", "-c", "user.name=a", *args], check=True, capture_output=True, text=True).stdout


def test_landing_refuses_a_harness_branch_that_strays_and_names_the_paths(dirs, tmp_path, monkeypatch, capsys):  # noqa: F811
    repo, wt = tmp_path / "repo", tmp_path / "wt"
    repo.mkdir()
    git(repo, "init", "-q", "-b", "main")
    git(repo, "commit", "-q", "--allow-empty", "-m", "base")
    git(repo, "worktree", "add", "-q", "-b", "harness/x", str(wt))
    (wt / "harness").mkdir()
    (wt / "harness" / "a.md").write_text("a")
    git(wt, "add", "-A")
    git(wt, "commit", "-q", "-m", "ok")
    Effort.harness().enlist("harness-x", pane_id="w9:p1", cwd=str(wt), role="harness")
    monkeypatch.setattr(cli, "ROOT", repo)
    landed = []
    monkeypatch.setattr(system, "land", lambda cwd, since=None, head=None: landed.append(cwd) or {"changed": [], "commits": []})
    monkeypatch.setattr(cli, "retire", lambda effort, name, member=None: {"exited": True})
    cli.cmd_land(argparse.Namespace(effort=HARNESS_TOKEN, agent="harness-x", head="abc"))
    assert landed == [str(wt)]
    (wt / "src").mkdir()
    (wt / "src" / "x.py").write_text("x")
    git(wt, "add", "-A")
    git(wt, "commit", "-q", "-m", "stray")
    Effort.harness().enlist("harness-x", pane_id="w9:p1", cwd=str(wt), role="harness")
    with pytest.raises(SystemExit, match="harness-x changed paths a Harness Agent may not: src/x.py"):
        cli.cmd_land(argparse.Namespace(effort=HARNESS_TOKEN, agent="harness-x", head="abc"))
    assert landed == [str(wt)]


def test_seans_answer_tells_the_agent_to_resolve_on_the_main_checkouts_page(page, monkeypatch):
    work = Effort.harness()
    work.enlist("harness-skills", pane_id="w5:p1", cwd="/wt", role="harness", session="s-h")
    work.add_pending(agent="harness-skills", repo="coordinator", context="Adopt it?", choices=["Adopt"], thread=[])
    page["live"] = [live("w5:p1", "idle", "s-h", "/wt")]
    sent = []
    monkeypatch.setattr(messages, "send", lambda to, text, sean=False: sent.append(text) or {"sent": 1, "to": to})
    web.answer(HARNESS_TOKEN, "q1", "Adopt")
    assert "`mcp__bus__resolve` with id q1" in sent[0] and "`mcp__bus__note`" in sent[0]


def test_concurrent_requests_all_get_the_harness_page(tmp_path, monkeypatch):
    # The Web Page's /state requests run on threads; the first ones to reach a new Harness page must not race each other.
    import threading
    from coordinator import effort as effort_mod
    for attempt in range(30):
        monkeypatch.setattr(effort_mod, "HARNESS", tmp_path / f"try{attempt}" / "harness")
        start, errors, seen = threading.Barrier(8), [], []

        def call():
            start.wait()
            try:
                page = Effort.harness()
                seen.append((page.roster, page.settings["kind"]))
            except Exception as e:  # noqa: BLE001
                errors.append(repr(e))

        threads = [threading.Thread(target=call) for _ in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert errors == [] and seen == [({}, "harness")] * 8
        assert [p.name for p in (tmp_path / f"try{attempt}").iterdir()] == ["harness"], "no draft left behind"
        assert [j["event"] for j in Effort.harness().journal(10)] == ["created"]
