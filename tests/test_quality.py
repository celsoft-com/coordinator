import argparse
import json
import shutil
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from coordinator import agents, cli, ending, herdr, messages, quality
from coordinator.effort import Effort

from test_core import dirs  # noqa: F401
from test_web import pair, request, site  # noqa: F401

REVIEW = Path(__file__).parent / "data" / "quality-review.json"


@pytest.fixture
def checkout(tmp_path):
    repo = tmp_path / "qr"
    (repo / "tmp").mkdir(parents=True)
    shutil.copy(REVIEW, repo / "tmp" / "quality-review.json")
    (repo / "tmp" / "quality-review.html").write_text("<html><script>alert(1)</script></html>")
    return repo


def write(repo, mutate):
    data = json.loads(REVIEW.read_text())
    mutate(data)
    (repo / "tmp" / "quality-review.json").write_text(json.dumps(data))


def test_load_orders_by_rating_and_rejects_bad_data(checkout):
    assert [r["id"] for r in quality.load(str(checkout))["recommendations"]] == ["r1", "r2", "r3"]
    write(checkout, lambda d: d["recommendations"][0].pop("example"))
    with pytest.raises(SystemExit, match="recommendation 1 is missing example"):
        quality.load(str(checkout))
    write(checkout, lambda d: d["recommendations"][1].update(rating="Must do"))
    with pytest.raises(SystemExit, match="rating 'Must do'"):
        quality.load(str(checkout))
    (checkout / "tmp" / "quality-review.json").write_text("{not json")
    with pytest.raises(SystemExit, match="not valid JSON"):
        quality.load(str(checkout))
    (checkout / "tmp" / "quality-review.json").unlink()
    with pytest.raises(SystemExit, match="no review"):
        quality.load(str(checkout))


def test_post_puts_every_recommendation_on_the_page_by_rating(dirs, checkout, capsys):  # noqa: F811
    effort = Effort.create("conv", "default")
    effort.enlist("conv-qr", repo=str(checkout), cwd=str(checkout), role="dev")
    cli.cmd_quality_post(argparse.Namespace(effort="conv", agent="conv-qr"))
    result = json.loads(capsys.readouterr().out)
    assert result["posted"] == ["q1", "q2", "q3"] and result["notify"] == "New quality review for qr: 3 recommendations, 1 strong."
    pending = effort.pending
    assert [pending[q]["rating"] for q in ("q1", "q2", "q3")] == ["Strong", "Worth exploring", "Speculative"]
    first = pending["q1"]
    assert first["context"].startswith("[Strong] Declare the test runner and a single test task\nExample: python3 -m pytest fails")
    assert (first["agent"], first["repo"], first["choices"]) == ("conv-qr", "qr", ["Do it", "Skip"])
    assert "rerun the full test suite before opening the PR" in first["draft"]
    assert first["background"].startswith("A Quality Agent reviewed the whole of qr at commit 335812d and rated this refactor Strong.")
    entry = quality.state(effort)["qr"]
    assert (entry["merged_since"], entry["commit"], entry["count"]) == (0, "335812d", 3)
    assert (effort.dir / "quality" / "qr.html").exists() and "follow_up" not in result
    write(checkout, lambda d: d.update(tmp_gitignored=False))
    assert "not gitignored" in quality.post(effort, str(checkout), str(checkout), "conv-qr")["follow_up"]


def test_cadence_three_merges_or_a_day(dirs, checkout, capsys):  # noqa: F811
    effort = Effort.create("conv", "default")
    effort.enlist("conv-qr", repo=str(checkout), cwd=str(checkout), role="dev")
    effort.enlist("conv-qr-quality", repo=str(checkout), cwd=str(checkout), role="quality")
    cli.cmd_quality_due(argparse.Namespace(effort="conv"))
    assert json.loads(capsys.readouterr().out) == [{"agent": "conv-qr", "repo": "qr", "due": True, "merged_since": 0, "reviewed_at": None}]
    quality.post(effort, str(checkout), str(checkout), "conv-qr")
    assert [quality.merged(effort, str(checkout), str(checkout))["due"] for _ in range(3)] == [False, False, True]
    entry = {"merged_since": 0, "reviewed_at": datetime.now(timezone.utc).isoformat()}
    assert not quality.is_due(entry)
    assert quality.is_due(entry, datetime.now(timezone.utc) + timedelta(hours=25))
    with pytest.raises(SystemExit, match="not a Repo Agent"):
        cli.cmd_quality_merged(argparse.Namespace(effort="conv", agent="conv-qr-quality"))


def test_review_starts_a_fresh_reviewer_with_the_slash_command(dirs, checkout, monkeypatch, capsys):  # noqa: F811
    effort = Effort.create("conv", "default")
    effort.enlist("conv-qr", pane_id="w2:p1", repo=str(checkout), cwd=str(checkout), role="dev", mode="main")
    calls = []
    monkeypatch.setattr(herdr, "split", lambda pane, cwd: calls.append(("split", pane)) or "w2:p2")
    monkeypatch.setattr(herdr, "start_agent", lambda name, pane, kind, args: calls.append(("start", name, pane)))
    monkeypatch.setattr(messages, "brief", lambda name, text: calls.append(("prompt", name, text)))
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: None)
    cli.cmd_quality_review(argparse.Namespace(effort="conv", agent="conv-qr"))
    assert not (checkout / "tmp" / "quality-review.json").exists(), "a stale review must never be posted again"
    assert calls[:2] == [("split", "w2:p1"), ("start", "conv-qr-quality", "w2:p2")]
    assert calls[2][2] == "Run the improve-codebase-architecture skill now (Skill tool) with the instructions in your role file, roles/quality.md."
    assert effort.roster["conv-qr-quality"]["role"] == "quality"

    calls.clear()
    monkeypatch.setattr(herdr, "agent_by_pane", lambda pane: {"pane_id": pane})
    monkeypatch.setattr(agents, "status", lambda name: "done")
    monkeypatch.setattr(ending, "exit_session", lambda pane, *a: calls.append(("end", pane)) or "exited")
    cli.cmd_quality_review(argparse.Namespace(effort="conv", agent="conv-qr"))
    assert calls[:2] == [("end", "w2:p2"), ("start", "conv-qr-quality", "w2:p2")]


def test_web_quality_section_and_sandboxed_report(site, checkout, monkeypatch):  # noqa: F811
    port, _ = site
    effort = Effort.create("conv", "default")
    quality.post(effort, str(checkout), str(checkout), "conv-qr")
    cookie = pair(port)
    _, _, body = request(port, "GET", "/", cookie=cookie)
    assert "<h1>Quality</h1>" in body and 'href="/quality/conv/qr"' in body and "3 recommendations" in body
    status, _, body = request(port, "GET", "/quality/conv/qr", cookie=cookie)
    assert status == 200 and body.index("Strong") < body.index("Worth exploring") < body.index("Speculative")
    assert "Declare the test runner" in body and "tests: 1 passed, 0 failed" in body
    status, headers, body = request(port, "GET", "/quality/conv/qr/architecture", cookie=cookie)
    assert status == 200 and "<script>alert(1)</script>" in body
    assert headers["Content-Security-Policy"].startswith("sandbox allow-scripts;") and "allow-same-origin" not in headers["Content-Security-Policy"]
    assert request(port, "GET", "/quality/conv/qr")[0] == 303
    for bad in ("/quality/conv/nope", "/quality/nope/qr", "/quality/conv/qr/other", "/quality/conv/..%2F..%2Fx"):
        assert request(port, "GET", bad, cookie=cookie)[0] == 404, bad
