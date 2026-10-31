import json
import re
import subprocess

import pytest

from coordinator import cli, issues, web

from test_web import pair, request, site  # noqa: F401


@pytest.fixture(autouse=True)
def store(tmp_path, monkeypatch):
    monkeypatch.setattr(issues, "ISSUES", tmp_path / "issues")
    return tmp_path / "issues"


def run(capsys, *argv):
    import sys

    sys.argv = ["coord", *argv]
    cli.main()
    return json.loads(capsys.readouterr().out)


def test_log_list_close_outlive_efforts(store, tmp_path, monkeypatch, capsys):
    from coordinator import effort as effort_mod
    from coordinator.effort import Effort

    (tmp_path / "archetypes" / "default").mkdir(parents=True)
    monkeypatch.setattr(effort_mod, "EFFORTS", tmp_path / "efforts")
    monkeypatch.setattr(effort_mod, "ARCHETYPES", tmp_path / "archetypes")
    repo = tmp_path / "platform"
    subprocess.run(["git", "init", "-q", "-b", "preview-budget", str(repo)], check=True)
    Effort.create("conv", "default").enlist("conv-platform", repo=str(repo), cwd=str(repo))

    first = run(capsys, "--effort", "conv", "issue", "log", "--agent", "conv-platform", "--pr", "142",
                "--title", "Preview tests: five screens go over their database lookup budget",
                "--details", "Five screens exceed the lookup budget on PR 142 but not on PR 139.")
    assert (first["id"], first["repo"], first["effort"], first["agent"], first["branch"], first["pr"]) == ("platform-1", "platform", "conv", "conv-platform", "preview-budget", "142")
    second = run(capsys, "--effort", "conv", "issue", "log", "--repo", "/r/cc/platform", "--title", "Rate limit never answers 429", "--details", "Hammered login 500 times, never limited.")
    assert second["id"] == "platform-2" and "agent" not in second and (store / "platform.jsonl").exists()
    with pytest.raises(SystemExit, match="pass --repo"):
        run(capsys, "--effort", "conv", "issue", "log", "--title", "t", "--details", "d")

    run(capsys, "issue", "close", "platform-2", "--note", "Limiter was off in preview; expected.")
    assert [i["id"] for i in run(capsys, "issue", "list", "--open")] == ["platform-1"]
    closed = run(capsys, "issue", "list", "--repo", "platform")[1]
    assert (closed["status"], closed["note"]) == ("closed", "Limiter was off in preview; expected.")
    with pytest.raises(SystemExit, match="already closed"):
        issues.close("platform-2", "again")
    with pytest.raises(SystemExit, match="no issue"):
        issues.close("pages-9", "x")

    import shutil
    shutil.rmtree(tmp_path / "efforts")
    assert [i["id"] for i in issues.issues()] == ["platform-1", "platform-2"]


def test_web_lists_open_follow_ups_by_repo(site):  # noqa: F811
    port, _ = site
    issues.log("pages", "Image upload <b>times out</b>", "Uploads over 5 MB time out after 30 seconds.", effort="conv")
    issues.log("platform", "Rate limit never answers 429", "Never limited after 500 tries.", agent="conv-platform")
    done = issues.log("platform", "Old flake", "Gone.")
    issues.close(done["id"], "fixed")
    _, _, body = request(port, "GET", "/", cookie=pair(port))
    assert "<h1>Follow-Ups</h1><span class=\"pill\">2 open</span>" in body and "Old flake" not in body
    assert body.index("<h2>pages</h2>") < body.index("<h2>platform</h2>")
    assert "&lt;b&gt;times out&lt;/b&gt;" in body and "<b>times out" not in body
    assert re.search(r"platform-1 · \d{4}-\d\d-\d\d · conv-platform", body)
