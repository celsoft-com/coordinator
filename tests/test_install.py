import json
import os
import plistlib
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from coordinator import install
from coordinator.effort import ROOT

ALL = [item["name"] for item in install.manifest(ROOT)]
REAPER = "~/Library/LaunchAgents/com.seanodell.claude-reaper.plist"


@pytest.fixture
def repo(tmp_path, monkeypatch):
    root = tmp_path / "repo"
    for part in ("jobs", "claude", "skills"):
        shutil.copytree(ROOT / "harness" / part, root / "harness" / part)
    shutil.copy(ROOT / "install.toml", root / "install.toml")
    calls = []

    def launchctl(*args):
        calls.append(args)
        return subprocess.CompletedProcess(args, 0, "", "")

    monkeypatch.setattr(install, "launchctl", launchctl)
    return SimpleNamespace(root=root, calls=calls)


def placed() -> Path:
    return install.expand(REAPER)


def test_first_install_places_the_reaper_and_loads_it_from_the_repo(repo):
    old = install.expand("~/.config/claude-reaper/config.json")
    old.parent.mkdir(parents=True)
    old.write_text("{}")
    result = install.run(root=repo.root)
    assert result["installed"] == ALL
    assert result["reloaded"] == ["reaper", "throttle"]
    assert result["retired"] == [str(old)] and not old.exists()
    plist = plistlib.loads(placed().read_bytes())
    assert plist["ProgramArguments"][1] == f"{repo.root}/harness/jobs/reaper/claude-reaper"
    assert plist["EnvironmentVariables"]["CLAUDE_REAPER_CONFIG"] == f"{repo.root}/harness/jobs/reaper/config.json"
    assert Path(plist["StandardErrorPath"]).parent.is_dir()
    assert any(c[0] == "bootstrap" and c[2] == str(placed()) for c in repo.calls)
    assert install.load_record()["reaper"]["hash"] == install.digest(placed().read_bytes())


def test_a_second_install_with_nothing_changed_does_nothing(repo):
    install.run(root=repo.root)
    repo.calls.clear()
    assert install.run(root=repo.root) == {"check": False, "unchanged": ALL}
    assert repo.calls == []


def test_a_changed_script_reloads_its_launchagent(repo):
    install.run(root=repo.root)
    script = repo.root / "harness/jobs/reaper/claude-reaper"
    script.write_text(script.read_text() + "\n")
    result = install.run(root=repo.root)
    assert result["changed"] == ["reaper-script"] and result["reloaded"] == ["reaper"]


def test_a_config_change_needs_no_reload(repo):
    install.run(root=repo.root)
    config = repo.root / "harness/jobs/reaper/config.json"
    config.write_text(config.read_text() + "\n")
    result = install.run(root=repo.root)
    assert result["changed"] == ["reaper-config"] and "reloaded" not in result


def test_a_hand_edited_plist_is_drift_and_put_back(repo):
    install.run(root=repo.root)
    good = placed().read_bytes()
    placed().write_bytes(good.replace(b"<integer>60</integer>", b"<integer>5</integer>"))
    result = install.run(root=repo.root)
    assert result["drift"] == ["reaper"] and result["changed"] == ["reaper"]
    assert placed().read_bytes() == good


def test_an_item_dropped_from_the_manifest_is_uninstalled(repo):
    install.run(root=repo.root)
    manifest = repo.root / "install.toml"
    manifest.write_text("[[item]]".join(b for b in manifest.read_text().split("[[item]]") if 'name = "reaper"' not in b).replace('reload = "reaper"\n', ""))
    repo.calls.clear()
    result = install.run(root=repo.root)
    assert result["removed"] == ["reaper"]
    assert not placed().exists()
    assert any(c[0] == "bootout" and c[1].endswith("/com.seanodell.claude-reaper") for c in repo.calls)
    assert "reaper" not in install.load_record()


def test_check_reports_without_touching_anything(repo):
    result = install.run(check=True, root=repo.root)
    assert result["installed"] == ALL
    assert not placed().exists() and not install.RECORD.exists() and repo.calls == []


def test_a_bad_manifest_is_refused(repo):
    manifest = repo.root / "install.toml"
    manifest.write_text(manifest.read_text().replace('method = "in-place"', 'method = "copy"', 1))
    with pytest.raises(install.InstallError, match="unknown method"):
        install.run(root=repo.root)


def test_a_failed_launchctl_load_is_reported_not_raised(repo, monkeypatch):
    monkeypatch.setattr(install, "launchctl", lambda *a: subprocess.CompletedProcess(a, 5 if a[0] == "bootstrap" else 0, "", "Input/output error"))
    result = install.run(root=repo.root)
    assert result["errors"] == [f"{n}: launchctl bootstrap: Input/output error" for n in ("reaper", "throttle")]


def load_reaper(monkeypatch):
    import importlib.machinery
    import importlib.util
    monkeypatch.delenv("CLAUDE_REAPER_CONFIG", raising=False)
    loader = importlib.machinery.SourceFileLoader("claude_reaper", str(ROOT / "harness/jobs/reaper/claude-reaper"))
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader("claude_reaper", loader))
    loader.exec_module(module)
    return module


def test_the_reaper_reads_its_config_beside_it_and_protects_this_repos_keep_dir(monkeypatch):
    reaper = load_reaper(monkeypatch)
    assert Path(reaper.CONFIG) == ROOT / "harness/jobs/reaper/config.json"
    config = json.loads(Path(reaper.CONFIG).read_text())
    assert reaper.protected(config) == [str(ROOT / "tmp/keep")]
    assert reaper.protected({"protect_dirs": ["/abs/keep"]}) == ["/abs/keep"]


def test_land_installs_in_a_fresh_process_from_the_main_checkout(monkeypatch, tmp_path):
    from coordinator import system
    seen = {}

    def fake(cmd, cwd, **kw):
        seen.update(cmd=cmd, cwd=cwd)
        return subprocess.CompletedProcess(cmd, 0, '[coord] noise\n{"check":false,"installed":["reaper"]}\n', "")

    monkeypatch.setattr(system.subprocess, "run", fake)
    assert system.run_install(tmp_path) == {"check": False, "installed": ["reaper"]}
    assert seen == {"cmd": ["mise", "run", "-q", "coord", "--", "install"], "cwd": tmp_path}


def test_a_failed_install_process_is_reported_not_raised(monkeypatch, tmp_path):
    from coordinator import system
    monkeypatch.setattr(system.subprocess, "run", lambda cmd, cwd, **kw: subprocess.CompletedProcess(cmd, 1, "", "error: unknown method 'copy'"))
    assert system.run_install(tmp_path) == {"errors": ["coord install exited 1: error: unknown method 'copy'"]}


def test_the_throttle_plist_renders_as_the_dotfiles_one_did(monkeypatch):
    home = Path("/Users/seanodell")
    repo = home / "Development/repos/seanodell/coordinator"
    monkeypatch.setattr(install, "HOME", home)
    old = (ROOT / "harness/from-dotfiles/home/private_Library/LaunchAgents/com.seanodell.coordinator-throttle.plist.tmpl").read_text()
    new = (ROOT / "harness/jobs/throttle/com.seanodell.coordinator-throttle.plist.tmpl").read_text()
    assert install.render(new, repo) == old.replace("{{ .chezmoi.homeDir }}", str(home))


def test_the_throttle_runs_from_the_repo_it_was_installed_from(repo):
    install.run(root=repo.root)
    plist = plistlib.loads(install.expand("~/Library/LaunchAgents/com.seanodell.coordinator-throttle.plist").read_bytes())
    assert plist["ProgramArguments"][0] == f"{repo.root}/.venv/bin/python"
    assert plist["WorkingDirectory"] == str(repo.root)
    assert Path(plist["StandardErrorPath"]) == repo.root / "tmp/throttle/stderr.log"
    assert Path(plist["StandardErrorPath"]).parent.is_dir()


SETTINGS = "~/.claude/settings.json"


def settings() -> dict:
    return json.loads(install.expand(SETTINGS).read_text())


def test_settings_keys_are_written_and_every_other_key_is_kept(repo):
    path = install.expand(SETTINGS)
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"model": "opus", "theme": "dark", "hooks": {"old": []}}))
    install.run(root=repo.root)
    data = settings()
    assert data["model"] == "opus" and data["theme"] == "dark"
    assert set(data) == {"model", "theme", "hooks", "permissions", "attribution", "enabledPlugins", "extraKnownMarketplaces"}
    commands = [h["command"] for groups in data["hooks"].values() for g in groups for h in g["hooks"]]
    assert f'sh "{repo.root}/harness/claude/hooks/deny-secret-reads.sh"' in commands
    assert not any("{{" in c for c in commands)
    assert path.stat().st_mode & 0o777 == 0o600


def test_a_missing_settings_file_is_created_private(repo):
    install.run(root=repo.root)
    assert install.expand(SETTINGS).stat().st_mode & 0o777 == 0o600
    assert settings()["attribution"] == {"commit": "", "pr": "", "sessionUrl": False}


def test_an_edited_owned_key_is_drift_and_put_back_but_other_keys_are_not(repo):
    install.run(root=repo.root)
    data = settings()
    good = data["permissions"]
    data["permissions"] = {"deny": []}
    data["theme"] = "light"
    install.expand(SETTINGS).write_text(json.dumps(data))
    result = install.run(root=repo.root)
    assert result["drift"] == ["claude-settings"] and result["changed"] == ["claude-settings"]
    assert settings()["permissions"] == good and settings()["theme"] == "light"


def test_unchanged_settings_are_not_rewritten(repo):
    install.run(root=repo.root)
    path = install.expand(SETTINGS)
    path.write_text(json.dumps({**settings(), "theme": "light"}))
    before = path.read_text()
    assert "claude-settings" in install.run(root=repo.root)["unchanged"]
    assert path.read_text() == before


def test_a_key_the_source_stops_owning_is_removed(repo):
    install.run(root=repo.root)
    source = repo.root / "harness/claude/settings.json"
    owned = json.loads(source.read_text())
    del owned["enabledPlugins"]
    source.write_text(json.dumps(owned))
    assert install.run(root=repo.root)["changed"] == ["claude-settings"]
    assert "enabledPlugins" not in settings() and "hooks" in settings()


def test_dropping_the_settings_item_removes_only_its_keys(repo):
    path = install.expand(SETTINGS)
    path.parent.mkdir(parents=True)
    path.write_text(json.dumps({"model": "opus"}))
    install.run(root=repo.root)
    manifest = repo.root / "install.toml"
    manifest.write_text("[[item]]".join(b for b in manifest.read_text().split("[[item]]") if 'name = "claude-settings"' not in b))
    assert install.run(root=repo.root)["removed"] == ["claude-settings"]
    assert settings() == {"model": "opus"}


def test_the_old_hook_copies_are_retired(repo):
    hooks = install.expand("~/.claude/hooks")
    hooks.mkdir(parents=True)
    for name in ("style-reminder.sh", "deny-secret-reads.sh", "herdr-agent-state.sh"):
        (hooks / name).write_text("#!/bin/sh\n")
    install.run(root=repo.root)
    assert [p.name for p in hooks.iterdir()] == ["herdr-agent-state.sh"]


def test_the_settings_source_keeps_herdrs_hook_and_uses_the_repo_copies():
    owned = json.loads((ROOT / "harness/claude/settings.json").read_text())
    commands = [h["command"] for groups in owned["hooks"].values() for g in groups for h in g["hooks"]]
    assert "bash '{{home}}/.claude/hooks/herdr-agent-state.sh' session" in commands
    assert [c for c in commands if "{{repo}}" in c] == [
        'sh "{{repo}}/harness/claude/hooks/style-reminder.sh" session',
        'sh "{{repo}}/harness/claude/hooks/style-reminder.sh"',
        'sh "{{repo}}/harness/claude/hooks/deny-secret-reads.sh"',
    ]


def test_the_settings_source_is_machine_independent_and_renders_as_before(monkeypatch):
    text = (ROOT / "harness/claude/settings.json").read_text()
    assert "/Users/" not in text
    monkeypatch.setattr(install, "HOME", Path("/Users/seanodell"))
    owned = install.render_values(json.loads(text), ROOT)
    assert owned["hooks"]["SessionStart"][0]["hooks"][0]["command"] == "bash '/Users/seanodell/.claude/hooks/herdr-agent-state.sh' session"


def run_reminder(script: Path, home: Path, *args: str, stdin: str = "") -> str:
    env = {"PATH": "/usr/bin:/bin", "HOME": str(home), "TMPDIR": str(home)}
    return subprocess.run(["sh", str(script), *args], input=stdin, capture_output=True, text=True, env=env, check=True).stdout


def test_the_style_reminder_reads_the_style_beside_it_never_home(repo, tmp_path):
    home = tmp_path / "fakehome"
    (home / ".claude").mkdir(parents=True)
    (home / ".claude" / "STYLE.md").write_text("WRONG\n")
    script = repo.root / "harness/claude/hooks/style-reminder.sh"
    (repo.root / "harness/claude/STYLE.md").write_text("RIGHT\n")
    assert run_reminder(script, home, "session") == "RIGHT\n"
    turns = [run_reminder(script, home, stdin='{"session_id":"s1"}') for _ in range(10)]
    assert turns[:9] == [""] * 9 and turns[9] == "RIGHT\n"


def test_the_old_style_copy_is_retired(repo):
    old = install.expand("~/.claude/STYLE.md")
    old.parent.mkdir(parents=True)
    old.write_text("# Style\n")
    assert str(old) in install.run(root=repo.root)["retired"]
    assert not old.exists()


GLOBAL_MD = "~/.claude/CLAUDE.md"


def test_the_global_claude_md_is_rendered_and_written_as_a_real_file(repo):
    dest = install.expand(GLOBAL_MD)
    dest.parent.mkdir(parents=True)
    target = dest.parent / "elsewhere.md"
    target.write_text("old\n")
    dest.symlink_to(target)
    install.run(root=repo.root)
    text = dest.read_text()
    assert not dest.is_symlink() and target.read_text() == "old\n"
    assert f"`{repo.root}/harness/claude/STYLE.md`" in text and "{{" not in text
    assert dest.stat().st_mode & 0o777 == 0o644


def test_a_global_claude_md_keeps_its_mode_and_drift_is_put_back(repo):
    dest = install.expand(GLOBAL_MD)
    dest.parent.mkdir(parents=True)
    dest.write_text("old\n")
    dest.chmod(0o600)
    install.run(root=repo.root)
    good = dest.read_text()
    assert dest.stat().st_mode & 0o777 == 0o600
    dest.write_text(good + "hand edit\n")
    result = install.run(root=repo.root)
    assert result["drift"] == ["claude-global-md"] and dest.read_text() == good


def test_dropping_the_global_claude_md_removes_it(repo):
    install.run(root=repo.root)
    manifest = repo.root / "install.toml"
    manifest.write_text("[[item]]".join(b for b in manifest.read_text().split("[[item]]") if 'name = "claude-global-md"' not in b))
    assert install.run(root=repo.root)["removed"] == ["claude-global-md"]
    assert not install.expand(GLOBAL_MD).exists()


def test_the_global_claude_md_points_at_the_repo_and_the_installed_skills_and_not_chezmoi():
    text = (ROOT / "harness/claude/CLAUDE.md").read_text()
    assert "@RTK.md" not in text and "toolkit:" not in text and "chezmoi edit" not in text and "~/.claude/STYLE.md" not in text
    assert "`{{repo}}/harness/claude/STYLE.md`" in text and "`{{repo}}/harness/claude/CLAUDE.md`" in text
    assert "the secrets skill" in text
    assert "## Dotfiles (chezmoi)" not in text and "not just chezmoi" not in text


def test_nothing_installed_from_harness_claude_uses_a_dash():
    for path in (ROOT / "harness/claude").rglob("*"):
        if path.is_file():
            text = path.read_text()
            assert "—" not in text and "–" not in text and "** - " not in text, path


SKILLS = sorted(p.name for p in (ROOT / "harness/skills").iterdir() if p.is_dir())
UPSTREAM = ["code-review", "codebase-design", "domain-modeling", "grilling", "improve-codebase-architecture", "teach"]
SEANS = [n for n in SKILLS if n not in UPSTREAM]


def test_every_skill_is_linked_from_claude_skills_to_the_repo(repo):
    install.run(root=repo.root)
    for name in SKILLS:
        link = install.expand(f"~/.claude/skills/{name}")
        assert link.is_symlink() and Path(os.readlink(link)) == repo.root / "harness/skills" / name
        assert (link / "SKILL.md").read_text().startswith(f"---\nname: {name}\n")


def test_old_skill_copies_and_lock_entries_are_retired(repo):
    agents = install.expand("~/.agents/skills")
    claude = install.expand("~/.claude/skills")
    for name in SEANS:
        (agents / f"seanodell-{name}").mkdir(parents=True)
        (agents / f"seanodell-{name}" / "SKILL.md").write_text("old")
    claude.mkdir(parents=True)
    (claude / "seanodell-herdr").symlink_to("../../.agents/skills/seanodell-herdr")
    (agents / "gh-axi").mkdir()
    lock = install.expand("~/.agents/.skill-lock.json")
    entries = {f"seanodell-{n}": {"source": "seanodell/common-skills"} for n in SEANS}
    lock.write_text(json.dumps({"version": 3, "skills": {**entries, "gh-axi": {"source": "kunchenguid/gh-axi"}}, "dismissed": {}}))
    lock.chmod(0o600)
    result = install.run(root=repo.root)
    assert f"{lock}#skills.seanodell-git-workflow" in result["retired"]
    assert sorted(p.name for p in agents.iterdir()) == ["gh-axi"]
    assert not (claude / "seanodell-herdr").is_symlink()
    data = json.loads(lock.read_text())
    assert data["skills"] == {"gh-axi": {"source": "kunchenguid/gh-axi"}} and data["version"] == 3
    assert lock.stat().st_mode & 0o777 == 0o600


def test_a_real_directory_where_a_skill_link_goes_is_an_error_and_kept(repo):
    real = install.expand("~/.claude/skills/herdr")
    real.mkdir(parents=True)
    (real / "SKILL.md").write_text("mine")
    result = install.run(root=repo.root)
    assert any(e.startswith("skill-herdr: ") and "not a symlink" in e for e in result["errors"])
    assert (real / "SKILL.md").read_text() == "mine"
    assert "skill-herdr" not in install.load_record()
    real.joinpath("SKILL.md").unlink()
    real.rmdir()
    assert "skill-herdr" in install.run(root=repo.root)["installed"]


def test_a_repointed_skill_link_is_drift_and_put_back(repo, tmp_path):
    install.run(root=repo.root)
    link = install.expand("~/.claude/skills/plan")
    link.unlink()
    link.symlink_to(tmp_path)
    result = install.run(root=repo.root)
    assert result["drift"] == ["skill-plan"] and Path(os.readlink(link)) == repo.root / "harness/skills/plan"


def test_an_edited_skill_is_reported_changed(repo):
    install.run(root=repo.root)
    skill = repo.root / "harness/skills/hello/SKILL.md"
    skill.write_text(skill.read_text() + "\n")
    assert install.run(root=repo.root)["changed"] == ["skill-hello"]


def test_dropping_a_skill_removes_only_its_link(repo):
    install.run(root=repo.root)
    manifest = repo.root / "install.toml"
    manifest.write_text("[[item]]".join(b for b in manifest.read_text().split("[[item]]") if 'name = "skill-plan"' not in b))
    assert install.run(root=repo.root)["removed"] == ["skill-plan"]
    assert not install.expand("~/.claude/skills/plan").exists() and (repo.root / "harness/skills/plan/SKILL.md").exists()


def test_skills_carry_no_old_names_no_reaper_and_no_dashes():
    text = "\n".join(p.read_text() for p in (ROOT / "harness/skills").rglob("*") if p.is_file())
    # Upstream text keeps its own hyphens (grilling's "**Q1** - **title**" is an output format), so only Sean's skills are held to that.
    seans = "\n".join(p.read_text() for n in SEANS for p in (ROOT / "harness/skills" / n).rglob("*") if p.is_file())
    import re
    assert not re.search(r"seanodell-(" + "|".join(SEANS) + r")(?![A-Za-z0-9_-])", text)
    assert "\u2014" not in text and "\u2013" not in text and "** - " not in seans
    assert not (ROOT / "harness/skills/herdr/scripts").exists()
    assert "harness/jobs/reaper/claude-reaper" in (ROOT / "harness/skills/herdr/SKILL.md").read_text()


def test_skill_descriptions_are_strict_yaml():
    # Claude Code reads frontmatter leniently, but strict readers silently skip a plain scalar holding ": " or " #".
    for path in (ROOT / "harness/skills").glob("*/SKILL.md"):
        line = next(l for l in path.read_text().splitlines() if l.startswith("description: "))
        value = line.removeprefix("description: ")
        assert value[:1] in "\"'" or (": " not in value and " #" not in value), path


def test_no_skill_installs_from_common_skills():
    for path in (ROOT / "harness/skills").rglob("*"):
        if path.is_file():
            text = path.read_text()
            assert "common-skills" not in text and "skills:install" not in text, path


def test_a_skill_replacing_its_own_destination_keeps_its_link(repo):
    old = install.expand("~/.claude/skills/grilling")
    old.parent.mkdir(parents=True)
    old.symlink_to("../../.agents/skills/grilling")
    first = install.run(root=repo.root)
    assert str(old) in first["retired"]
    assert Path(os.readlink(old)) == repo.root / "harness/skills/grilling"
    second = install.run(root=repo.root)
    assert "retired" not in second and old.is_symlink()


def test_the_chezmoi_skill_is_gone_and_nothing_hands_it_work():
    assert not (ROOT / "harness/skills/chezmoi").exists()
    assert all(item["name"] != "skill-chezmoi" for item in install.manifest(ROOT))
    for name in ("shell-config", "homebrew"):
        assert "`chezmoi`" not in (ROOT / "harness/skills" / name / "SKILL.md").read_text()


def test_secrets_pull_on_path_is_a_link_to_the_skill_and_replaces_the_shim(repo):
    shim = install.expand("~/.local/bin/secrets-pull")
    shim.parent.mkdir(parents=True)
    shim.write_text("#!/usr/bin/env bash\n# old shim\n")
    result = install.run(root=repo.root)
    assert str(shim) in result["retired"]
    assert Path(os.readlink(shim)) == repo.root / "harness/skills/1password/scripts/secrets-pull"
    assert "retired" not in install.run(root=repo.root)


def test_1password_scripts_need_no_shim_service_account_or_org():
    scripts = ROOT / "harness/skills/1password/scripts"
    assert not (scripts / "secrets-pull-shim").exists()
    text = "\n".join(p.read_text() for p in scripts.iterdir())
    for gone in ("_heal_shim", "install_shim", "OP_SERVICE_ACCOUNT_TOKEN", "token-set", "OP_DEV_VAULT", "widgetco"):
        assert gone not in text, gone
