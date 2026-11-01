"""The one-time import of state kept in files before the bus, run when the bus starts with no state file.

Each imported file is moved under tmp/bus/legacy/ so nothing reads it by mistake afterwards and it can still be looked at.
"""
import json
from pathlib import Path


JSON = {"effort.json": "settings", "roster.json": "roster", "pending.json": "pending", "lineup.json": "lineup",
        "watch.json": "watch", "quality.json": "quality"}
LINES = {"journal.jsonl": "journal", "resolved.jsonl": "resolved", "reports.jsonl": "reports", "precedents.jsonl": "precedents"}


def lines(path: Path) -> list:
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def effort_state(folder: Path, moved: list[Path]) -> dict:
    found = {}
    for name, key in JSON.items():
        if (folder / name).exists():
            found[key] = json.loads((folder / name).read_text())
            moved.append(folder / name)
    for name, key in LINES.items():
        if (folder / name).exists():
            found[key] = lines(folder / name)
            moved.append(folder / name)
    ids = [int(k[1:]) for k in [*found.get("pending", {}), *(r["id"] for r in found.get("resolved", []))] if k[1:].isdigit()]
    found["ids"] = max(ids, default=0)
    return found


def folders(root: Path) -> list[Path]:
    return sorted(p for p in root.iterdir() if p.is_dir() and (p / "effort.json").exists()) if root.is_dir() else []


def load(state: dict, tmp: Path) -> list[Path]:
    """Fill a new bus from the old files under tmp/ and return those files; nothing is moved or written here."""
    moved: list[Path] = []
    state["efforts"] = {p.name: effort_state(p, moved) for p in folders(tmp / "efforts")}
    state["maintenance"] = {p.name: effort_state(p, moved) for p in folders(tmp / "maintenance")}
    for key, folder in (("overwatch", tmp / "overwatch"), ("harness", tmp / "harness")):
        if (folder / "effort.json").exists():
            state[key] = effort_state(folder, moved)
    plans_dir = tmp / "plans"
    state["plans"] = {}
    for folder in sorted(p for p in plans_dir.iterdir() if p.is_dir()) if plans_dir.is_dir() else []:
        entry = {}
        if (folder / "session.json").exists():
            entry["session"] = json.loads((folder / "session.json").read_text())
            moved.append(folder / "session.json")
        if (folder / "log.jsonl").exists():
            entry["log"] = lines(folder / "log.jsonl")
            moved.append(folder / "log.jsonl")
        if entry:
            state["plans"][folder.name] = entry
    state["issues"] = {}
    for path in sorted((tmp / "issues").glob("*.jsonl")) if (tmp / "issues").is_dir() else []:
        state["issues"][path.stem] = lines(path)
        state.setdefault("issue_ids", {})[path.stem] = sum(1 for e in state["issues"][path.stem] if "title" in e)
        moved.append(path)
    return moved


def move(moved: list[Path], tmp: Path) -> None:
    keep = tmp / "bus" / "legacy"
    for path in moved:
        target = keep / path.relative_to(tmp)
        target.parent.mkdir(parents=True, exist_ok=True)
        path.replace(target)


STATE_DIRS = ("efforts", "maintenance", "overwatch", "harness", "plans", "issues")


def dry_run(tmp: Path) -> dict:
    """What the import would do to tmp/ as it is now, reading only: counts per Effort, every file it would move, and
    every file in those folders it would neither import nor leave as a known file, so the live shape can be checked."""
    state: dict = {}
    moved = load(state, tmp)
    imported = set(moved)
    known = {"orders.md", "policy.md", "CLAUDE.md", "plan.json"}
    unknown = sorted(str(p.relative_to(tmp)) for d in STATE_DIRS if (tmp / d).exists()
                     for p in ([tmp / d] if (tmp / d).is_file() else (tmp / d).rglob("*"))
                     if p.is_file() and p not in imported and p.name not in known
                     and not any(part in ("handoffs", "agents", "quality", "audits") for part in p.relative_to(tmp).parts))
    efforts = {f"{kind}/{slug}": {k: len(v) for k, v in e.items() if isinstance(v, (list, dict))}
               for kind in ("efforts", "maintenance") for slug, e in state.get(kind, {}).items()}
    efforts |= {k: {kk: len(vv) for kk, vv in state[k].items() if isinstance(vv, (list, dict))} for k in ("overwatch", "harness") if k in state}
    return {"tmp": str(tmp), "state_exists": (tmp / "bus" / "state.json").exists(), "efforts": efforts,
            "plans": sorted(state["plans"]), "issues": {r: len(v) for r, v in state["issues"].items()},
            "would_move": len(moved), "files": [str(p.relative_to(tmp)) for p in moved], "left_alone_unknown": unknown}


if __name__ == "__main__":
    import sys
    from coordinator.bus import MAIN
    print(json.dumps(dry_run(Path(sys.argv[1]) if len(sys.argv) > 1 else MAIN / "tmp"), indent=2))
