import fcntl
import json
import re
from contextlib import contextmanager
from pathlib import Path

from coordinator.effort import ROOT, now

ISSUES = ROOT / "tmp" / "issues"


def repo_key(repo: str) -> str:
    key = re.sub(r"[^A-Za-z0-9._-]+", "-", Path(repo).name).strip("-.")
    if not key:
        raise SystemExit(f"not a repo name: {repo!r}")
    return key


@contextmanager
def _locked():
    ISSUES.mkdir(parents=True, exist_ok=True)
    with (ISSUES / ".lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def _events(repo: str) -> list[dict]:
    path = ISSUES / f"{repo}.jsonl"
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()] if path.exists() else []


def _append(repo: str, event: dict) -> None:
    with (ISSUES / f"{repo}.jsonl").open("a") as f:
        f.write(json.dumps(event, ensure_ascii=False) + "\n")


def log(repo: str, title: str, details: str, **context) -> dict:
    repo = repo_key(repo)
    with _locked():
        n = sum(1 for e in _events(repo) if "title" in e) + 1
        issue = {"id": f"{repo}-{n}", "repo": repo, "at": now(), "title": title, "details": details, **{k: v for k, v in context.items() if v}}
        _append(repo, issue)
    return issue


def issues(repo: str | None = None) -> list[dict]:
    repos = [repo_key(repo)] if repo else sorted(p.stem for p in ISSUES.glob("*.jsonl"))
    found = []
    for r in repos:
        by_id: dict[str, dict] = {}
        for e in _events(r):
            if "title" in e:
                by_id[e["id"]] = {**e, "status": "open"}
            elif e["id"] in by_id:
                by_id[e["id"]].update(status="closed", closed=e["at"], note=e["note"])
        found += by_id.values()
    return found


def close(issue_id: str, note: str) -> dict:
    repo = issue_id.rsplit("-", 1)[0]
    with _locked():
        match = next((i for i in issues(repo) if i["id"] == issue_id), None) if (ISSUES / f"{repo}.jsonl").exists() else None
        if not match:
            raise SystemExit(f"no issue {issue_id}")
        if match["status"] == "closed":
            raise SystemExit(f"{issue_id} is already closed")
        _append(repo, {"id": issue_id, "at": now(), "note": note})
    return {**match, "status": "closed", "note": note}
