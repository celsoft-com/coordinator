import json
import shutil
from datetime import datetime, timezone
from pathlib import Path

from coordinator.effort import Effort, now
from coordinator.issues import repo_key

RATINGS = ["Strong", "Worth exploring", "Speculative"]
REVIEW_JSON = Path("tmp") / "quality-review.json"
REVIEW_HTML = Path("tmp") / "quality-review.html"
MERGES_DUE = 3
SECONDS_DUE = 86400
FIELDS = ("id", "rating", "title", "example", "files", "refactor")


def state(effort: Effort) -> dict:
    return effort.get("quality", {})


def save(effort: Effort, data: dict) -> None:
    effort.put("quality", data)


def merged(effort: Effort, repo: str, cwd: str) -> dict:
    data = state(effort)
    entry = data.setdefault(repo_key(repo), {})
    entry.update(cwd=cwd, merged_since=entry.get("merged_since", 0) + 1)
    save(effort, data)
    return {"repo": repo_key(repo), "merged_since": entry["merged_since"], "due": is_due(entry)}


def is_due(entry: dict, at: datetime | None = None) -> bool:
    if entry.get("merged_since", 0) >= MERGES_DUE or not entry.get("reviewed_at"):
        return True
    at = at or datetime.now(timezone.utc)
    return (at - datetime.fromisoformat(entry["reviewed_at"])).total_seconds() >= SECONDS_DUE


def load(cwd: str) -> dict:
    path = Path(cwd) / REVIEW_JSON
    if not path.exists():
        raise SystemExit(f"no review at {path}; the Quality Agent writes it last")
    try:
        review = json.loads(path.read_text())
    except json.JSONDecodeError as e:
        raise SystemExit(f"{path} is not valid JSON: {e}")
    recs = review.get("recommendations")
    if not isinstance(recs, list):
        raise SystemExit(f"{path} has no recommendations list")
    for i, rec in enumerate(recs):
        missing = [f for f in FIELDS if not rec.get(f)]
        if missing:
            raise SystemExit(f"{path} recommendation {i + 1} is missing {', '.join(missing)}")
        if rec["rating"] not in RATINGS:
            raise SystemExit(f"{path} recommendation {rec['id']} has rating {rec['rating']!r}; use one of {', '.join(RATINGS)}")
    review["recommendations"] = sorted(recs, key=lambda r: RATINGS.index(r["rating"]))
    return review


def context(rec: dict) -> str:
    files = rec["files"] if isinstance(rec["files"], str) else ", ".join(rec["files"])
    lines = [f"[{rec['rating']}] {rec['title']}", f"Example: {rec['example']}", f"Refactor: {rec['refactor']}", f"Files: {files}"]
    if rec.get("why"):
        lines.append(f"Why: {rec['why']}")
    return "\n".join(lines)


def background(key: str, review: dict, rec: dict) -> str:
    at = f" at commit {review['commit']}" if review.get("commit") else ""
    return (f"A Quality Agent reviewed the whole of {key}{at} and rated this refactor {rec['rating']}. Do it hands it to "
            f"{key}'s Repo Agent on its own branch with behavior kept the same; Skip drops it.")


def post(effort: Effort, repo: str, cwd: str, dev_agent: str) -> dict:
    review = load(cwd)
    key = repo_key(repo)
    folder = effort.dir / "quality"
    folder.mkdir(exist_ok=True)
    (folder / f"{key}.json").write_text(json.dumps(review, indent=2, ensure_ascii=False) + "\n")
    html = Path(cwd) / REVIEW_HTML
    if html.exists():
        shutil.copy(html, folder / f"{key}.html")
    elif (folder / f"{key}.html").exists():
        (folder / f"{key}.html").unlink()
    posted = []
    for rec in review["recommendations"]:
        pid = effort.add_pending(
            agent=dev_agent, repo=key, about=f"quality review of {key}, recommendation {rec['id']}",
            context=context(rec), choices=["Do it", "Skip"], thread=[], rating=rec["rating"], background=background(key, review, rec),
            draft=f"Sean accepted this refactor from the quality review of {key} (tmp/quality-review.json, {rec['id']}): {rec['title']}. "
                  f"{rec['refactor']} Do it on its own branch, keep behavior the same, and rerun the full test suite before opening the PR.",
        )
        posted.append(pid)
    data = state(effort)
    data.setdefault(key, {}).update(cwd=cwd, merged_since=0, reviewed_at=now(), commit=review.get("commit"), count=len(posted))
    save(effort, data)
    strong = sum(1 for r in review["recommendations"] if r["rating"] == "Strong")
    result = {"repo": key, "posted": posted, "notify": f"New quality review for {key}: {len(posted)} recommendations, {strong} strong."}
    if review.get("tmp_gitignored") is False:
        result["follow_up"] = f"tmp/ is not gitignored in {key}; log it with issue log"
    return result


def reports() -> list[dict]:
    latest: dict[str, dict] = {}
    for slug in Effort.all():
        effort = Effort(slug)
        for key, entry in state(effort).items():
            data = effort.dir / "quality" / f"{key}.json"
            if entry.get("reviewed_at") and data.exists() and entry["reviewed_at"] > latest.get(key, {}).get("reviewed_at", ""):
                latest[key] = {"slug": slug, "repo": key, **entry, "html": (effort.dir / "quality" / f"{key}.html").exists()}
    return sorted(latest.values(), key=lambda r: r["repo"])


def report(slug: str, key: str) -> tuple[dict, Path] | None:
    if slug not in Effort.all():
        return None
    folder = Effort(slug).dir / "quality"
    data = folder / f"{key}.json"
    if key not in state(Effort(slug)) or not data.exists():
        return None
    return json.loads(data.read_text()), folder / f"{key}.html"
