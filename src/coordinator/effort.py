import json
import os
import re
import shutil
import tempfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EFFORTS = ROOT / "tmp" / "efforts"
# A Maintenance Effort is system work the Maintainer builds, one per system Plan; it keeps the same state as an Effort.
MAINTENANCE = ROOT / "tmp" / "maintenance"
MAINTENANCE_PREFIX = "maintenance:"
OVERWATCH = ROOT / "tmp" / "overwatch"
# The one Harness page: every Harness Agent task the Overwatcher starts keeps its state here. Its token never collides with an Effort slug.
HARNESS = ROOT / "tmp" / "harness"
HARNESS_TOKEN = "harness:"
ARCHETYPES = ROOT / "archetypes"
CARRIED = ["orders.md", "policy.md", "precedents.jsonl"]

DEFAULTS = {"gate_model": "typesafe/jev-router", "threshold": 0.85}
REPORT_STATES = ("working", "blocked", "done", "abandoned")
FINAL_STATES = ("done", "abandoned")
# An Effort with no Journal entry or Status Report for this long, and not done or abandoned, is stalled.
STALL_HOURS = 6


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def agent_name(*parts: str) -> str:
    name = re.sub(r"[^a-z0-9_-]+", "-", "-".join(parts).lower()).strip("-")
    if not name[:1].isalpha():
        name = "a" + name
    return name[:32].rstrip("-")


def headline(item: dict) -> str:
    who = " · ".join(filter(None, [item.get("repo"), item.get("agent")]))
    about = item.get("about", "")
    return f"{who}: {about}" if who and about else who or about


class Effort:
    def __init__(self, slug: str, dir: Path | None = None):
        self.slug = slug
        self.dir = dir or EFFORTS / slug

    @classmethod
    def overwatch(cls) -> "Effort":
        effort = cls("overwatch", OVERWATCH)
        if not effort.dir.is_dir():
            effort.dir.mkdir(parents=True)
            effort.write_json("roster.json", {})
            effort.write_json("effort.json", {"slug": "overwatch", "created": now(), **DEFAULTS})
        return effort

    @classmethod
    def harness(cls) -> "Effort":
        effort = cls("harness", HARNESS)
        if not effort.dir.is_dir():
            # Every /state request reaches here, often at once: the page is built aside and renamed into place in one step,
            # so a concurrent caller sees either the whole page or none, and the loser of the race just uses the winner's.
            effort.dir.parent.mkdir(parents=True, exist_ok=True)
            draft = cls("harness", Path(tempfile.mkdtemp(prefix=".harness-", dir=effort.dir.parent)))
            draft.write_json("roster.json", {})
            draft.write_json("effort.json", {"slug": "harness", "kind": "harness", "created": now(), **DEFAULTS})
            draft.log("created", kind="harness")
            try:
                draft.dir.rename(effort.dir)
            except OSError:
                shutil.rmtree(draft.dir, ignore_errors=True)
                if not effort.dir.is_dir():
                    raise
        return effort

    @classmethod
    def maintenance(cls, slug: str) -> "Effort":
        effort = cls(slug, MAINTENANCE / slug)
        if not effort.dir.is_dir():
            if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", slug):
                raise SystemExit(f"Maintenance Effort {slug!r} must be lowercase letters, digits, and dashes")
            effort.dir.mkdir(parents=True)
            effort.write_json("roster.json", {})
            effort.write_json("effort.json", {"slug": slug, "kind": "maintenance", "created": now(), **DEFAULTS})
            effort.log("created", kind="maintenance")
        return effort

    @staticmethod
    def maintenance_all() -> list[str]:
        return sorted(p.name for p in MAINTENANCE.iterdir() if p.is_dir()) if MAINTENANCE.is_dir() else []

    @property
    def is_maintenance(self) -> bool:
        return self.settings.get("kind") == "maintenance"

    @classmethod
    def current(cls, slug: str | None = None) -> "Effort":
        slug = slug or os.environ.get("COORD_EFFORT")
        if not slug:
            return cls.overwatch()
        if slug == HARNESS_TOKEN:
            return cls.harness()
        if slug.startswith(MAINTENANCE_PREFIX):
            return cls.maintenance(slug[len(MAINTENANCE_PREFIX):])
        effort = cls(slug)
        if not effort.dir.is_dir():
            raise SystemExit(f"no Effort named {slug} in {EFFORTS}")
        return effort

    @classmethod
    def create(cls, slug: str, archetype: str) -> "Effort":
        effort = cls(slug)
        if effort.dir.exists():
            raise SystemExit(f"Effort {slug} already exists")
        source = ARCHETYPES / archetype
        if not source.is_dir():
            raise SystemExit(f"no Archetype named {archetype} in {ARCHETYPES}")
        effort.dir.mkdir(parents=True)
        for name in CARRIED:
            if (source / name).exists():
                shutil.copy(source / name, effort.dir / name)
        lineup = source / "lineup.json"
        effort.write_json("lineup.json", json.loads(lineup.read_text()) if lineup.exists() else [])
        effort.write_json("roster.json", {})
        effort.lessons_file()
        effort.write_json("effort.json", {"slug": slug, "archetype": archetype, "created": now(), **DEFAULTS})
        effort.log("created", archetype=archetype)
        return effort

    def lessons_file(self) -> Path:
        path = self.dir / "CLAUDE.md"
        if not path.exists():
            path.write_text(f"# Effort {self.slug}\n\nLessons that apply only to this Effort. Lessons for every Coordinator go to the Overwatcher.\n")
        return path

    @staticmethod
    def all() -> list[str]:
        return sorted(p.name for p in EFFORTS.iterdir() if p.is_dir()) if EFFORTS.is_dir() else []

    def read_json(self, name: str):
        return json.loads((self.dir / name).read_text())

    def write_json(self, name: str, data) -> None:
        (self.dir / name).write_text(json.dumps(data, indent=2) + "\n")

    @property
    def settings(self) -> dict:
        return self.read_json("effort.json")

    def update_settings(self, **changes) -> None:
        self.write_json("effort.json", {**self.settings, **changes})

    @property
    def roster(self) -> dict[str, dict]:
        return self.read_json("roster.json")

    def enlist(self, name: str, **entry) -> None:
        roster = self.roster
        roster[name] = {**roster.get(name, {}), **entry, "joined": now()}
        self.write_json("roster.json", roster)
        self.log("enlisted", agent=name, **entry)

    def update_member(self, name: str, **changes) -> None:
        roster = self.roster
        roster[name].update(changes)
        self.write_json("roster.json", roster)

    def discharge(self, name: str) -> None:
        roster = self.roster
        entry = roster.pop(name, None)
        if entry is None:
            return
        self.write_json("roster.json", roster)
        self.log("discharged", agent=name, pane_id=entry.get("pane_id"))

    def log(self, event: str, **data) -> None:
        with (self.dir / "journal.jsonl").open("a") as f:
            f.write(json.dumps({"at": now(), "event": event, **data}) + "\n")

    def journal(self, limit: int) -> list[dict]:
        path = self.dir / "journal.jsonl"
        lines = path.read_text().splitlines() if path.exists() else []
        return [json.loads(line) for line in lines[-limit:]]

    def progress(self) -> dict:
        report = (self.reports(1) or [{}])[0]
        last = (self.journal(1) or [{}])[0]
        active = max(filter(None, [report.get("at"), last.get("at"), self.settings.get("created")]), default=None)
        hours = (datetime.now(timezone.utc) - datetime.fromisoformat(active)).total_seconds() / 3600 if active else 0
        state = report.get("state")
        hold = self.settings.get("hold")
        stalled = state not in FINAL_STATES and not self.settings.get("stopped") and not hold and hours >= STALL_HOURS
        return {"state": state or "no report", "active": active, **({"hold": hold["reason"]} if hold else {}), **({"stalled_hours": int(hours)} if stalled else {})}

    def precedents(self) -> list[dict]:
        path = self.dir / "precedents.jsonl"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def add_precedent(self, category: str, request: str, draft: str, answer: str, agreed: bool) -> None:
        entry = {"at": now(), "category": category, "request": request, "draft": draft, "answer": answer, "agreed": agreed}
        with (self.dir / "precedents.jsonl").open("a") as f:
            f.write(json.dumps(entry) + "\n")
        self.log("precedent", category=category, agreed=agreed)

    @property
    def pending(self) -> dict[str, dict]:
        path = self.dir / "pending.json"
        return json.loads(path.read_text()) if path.exists() else {}

    def add_pending(self, **item) -> str:
        pending = self.pending
        # Ids never repeat within an effort, since chat questions name their decision by id.
        used = [*pending, *(r["id"] for r in self.resolved(10**6))]
        pid = f"q{max((int(k[1:]) for k in used), default=0) + 1}"
        pending[pid] = {"at": now(), **item}
        self.write_json("pending.json", pending)
        self.log("escalated", id=pid, **item)
        return pid

    def add_to_thread(self, pid: str, sender: str, text: str) -> dict:
        pending = self.pending
        if pid not in pending:
            raise SystemExit(f"no pending question {pid}")
        pending[pid].setdefault("thread", []).append({"at": now(), "from": sender, "text": text})
        self.write_json("pending.json", pending)
        self.log("thread", id=pid, sender=sender, text=text)
        return pending[pid]

    def pop_pending(self, pid: str, outcome: str | None = None) -> dict:
        pending = self.pending
        if pid not in pending:
            raise SystemExit(f"no pending question {pid}")
        item = pending.pop(pid)
        self.write_json("pending.json", pending)
        with (self.dir / "resolved.jsonl").open("a") as f:
            f.write(json.dumps({"id": pid, **item, "resolved": now(), "outcome": outcome}) + "\n")
        return item

    def resolved(self, limit: int) -> list[dict]:
        path = self.dir / "resolved.jsonl"
        lines = path.read_text().splitlines() if path.exists() else []
        return [json.loads(line) for line in lines[-limit:]]

    def reports(self, limit: int) -> list[dict]:
        path = self.dir / "reports.jsonl"
        lines = path.read_text().splitlines() if path.exists() else []
        return [json.loads(line) for line in lines[-limit:]]

    def report(self, state: str, summary: str, results: list[dict], drop: list[str], short: str | None = None) -> dict:
        if state not in REPORT_STATES:
            raise SystemExit(f"state must be one of {', '.join(REPORT_STATES)}")
        for r in results:
            if r.get("url") and not re.match(r"https?://", r["url"]):
                raise SystemExit(f"link {r['label']} must be an http or https URL")
        # Results carry over from the last report, so each report holds every result so far; a new one with the same label replaces it.
        last = self.reports(1)
        new = {r["label"] for r in results}
        kept = [r for r in (last[0]["results"] if last else []) if r["label"] not in new and r["label"] not in drop]
        entry = {"at": now(), "state": state, "summary": summary, "results": kept + results, **({"short": short} if short else {})}
        with (self.dir / "reports.jsonl").open("a") as f:
            f.write(json.dumps(entry) + "\n")
        self.log("report", state=state)
        return entry

    def confidence(self) -> dict[str, dict]:
        total, agreed = Counter(), Counter()
        for p in self.precedents():
            total[p["category"]] += 1
            agreed[p["category"]] += p["agreed"]
        return {c: {"seen": total[c], "agreed": agreed[c], "rate": round(agreed[c] / total[c], 2)} for c in total}

    def save_archetype(self, name: str) -> Path:
        target = ARCHETYPES / name
        target.mkdir(parents=True, exist_ok=True)
        for file in CARRIED:
            if (self.dir / file).exists():
                shutil.copy(self.dir / file, target / file)
        keep = ("repo", "mode", "role", "kind", "brief")
        lineup = [{"name": n, **{k: v for k, v in e.items() if k in keep}} for n, e in self.roster.items()]
        (target / "lineup.json").write_text(json.dumps(lineup, indent=2) + "\n")
        self.log("archetype_saved", archetype=name)
        return target
