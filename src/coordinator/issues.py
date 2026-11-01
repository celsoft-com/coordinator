import re
from pathlib import Path

from coordinator import bus
from coordinator.effort import now


def repo_key(repo: str) -> str:
    key = re.sub(r"[^A-Za-z0-9._-]+", "-", Path(repo).name).strip("-.")
    if not key:
        raise SystemExit(f"not a repo name: {repo!r}")
    return key


def _events(repo: str) -> list[dict]:
    return bus.read(["issues", repo], [])


def log(repo: str, title: str, details: str, **context) -> dict:
    repo = repo_key(repo)
    n = bus.counter(["issue_ids", repo])
    issue = {"id": f"{repo}-{n}", "repo": repo, "at": now(), "title": title, "details": details, **{k: v for k, v in context.items() if v}}
    bus.append(["issues", repo], issue)
    return issue


def issues(repo: str | None = None) -> list[dict]:
    repos = [repo_key(repo)] if repo else bus.keys(["issues"])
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
    match = next((i for i in issues(repo) if i["id"] == issue_id), None)
    if not match:
        raise SystemExit(f"no issue {issue_id}")
    if match["status"] == "closed":
        raise SystemExit(f"{issue_id} is already closed")
    bus.append(["issues", repo], {"id": issue_id, "at": now(), "note": note})
    return {**match, "status": "closed", "note": note}
