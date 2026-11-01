"""The one-time import of state kept in files before the bus, run when the bus starts with no state file.

Each imported file is moved under tmp/bus/legacy/ so nothing reads it by mistake afterwards and it can still be looked at.
"""
import json
from pathlib import Path

from coordinator.bus import MAIN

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


def load(state: dict) -> None:
    moved: list[Path] = []
    tmp = MAIN / "tmp"
    state["efforts"] = {p.name: effort_state(p, moved) for p in folders(tmp / "efforts")}
    state["maintenance"] = {p.name: effort_state(p, moved) for p in folders(tmp / "maintenance")}
    for key, folder in (("overwatch", tmp / "overwatch"), ("harness", tmp / "harness")):
        if (folder / "effort.json").exists():
            state[key] = effort_state(folder, moved)
    plans_dir = tmp / "plans"
    state["plans"] = {}
    for folder in sorted(plans_dir.iterdir()) if plans_dir.is_dir() else []:
        entry = {}
        if (folder / "session.json").exists():
            entry["session"] = json.loads((folder / "session.json").read_text())
            moved.append(folder / "session.json")
        if (folder / "log.jsonl").exists():
            entry["log"] = lines(folder / "log.jsonl")
            moved.append(folder / "log.jsonl")
        if entry:
            state["plans"][folder.name] = entry
    issues_dir = tmp / "issues"
    state["issues"] = {}
    for path in sorted(issues_dir.glob("*.jsonl")) if issues_dir.is_dir() else []:
        state["issues"][path.stem] = lines(path)
        state.setdefault("issue_ids", {})[path.stem] = sum(1 for e in state["issues"][path.stem] if "title" in e)
        moved.append(path)
    keep = tmp / "bus" / "legacy"
    for path in moved:
        target = keep / (path.relative_to(tmp) if path.is_relative_to(tmp) else path.name)
        target.parent.mkdir(parents=True, exist_ok=True)
        path.replace(target)
