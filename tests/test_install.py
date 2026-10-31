import plistlib
import shutil
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from coordinator import install
from coordinator.effort import ROOT

REAPER = "~/Library/LaunchAgents/com.seanodell.claude-reaper.plist"


@pytest.fixture
def repo(tmp_path, monkeypatch):
    root = tmp_path / "repo"
    shutil.copytree(ROOT / "harness" / "jobs", root / "harness" / "jobs")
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
    assert result["installed"] == ["reaper-script", "reaper-config", "reaper", "throttle"]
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
    assert install.run(root=repo.root) == {"check": False, "unchanged": ["reaper-script", "reaper-config", "reaper", "throttle"]}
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
    assert result["installed"] == ["reaper-script", "reaper-config", "reaper", "throttle"]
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


def test_the_reaper_protects_this_repos_keep_dir():
    import json
    config = json.loads((ROOT / "harness/jobs/reaper/config.json").read_text())
    assert config["protect_dirs"] == ["~/Development/repos/seanodell/coordinator/tmp/keep"]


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
