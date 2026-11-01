import hashlib
import json
import os
import re
import shutil
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from coordinator import bus, reports

ROOT = Path(__file__).resolve().parents[2]
# Effort state lives in the bus; these folders keep only an Effort's files (Orders, Policy, Lessons, Handoff Notes), in the main checkout.
EFFORTS = bus.MAIN / "tmp" / "efforts"
# A Maintenance Effort is system work the Maintainer builds, one per system Plan; it keeps the same state as an Effort.
MAINTENANCE = bus.MAIN / "tmp" / "maintenance"
MAINTENANCE_PREFIX = "maintenance:"
OVERWATCH = bus.MAIN / "tmp" / "overwatch"
# The one Harness page: every Harness Agent task the Overwatcher starts keeps its state here. Its token never collides with an Effort slug.
HARNESS = bus.MAIN / "tmp" / "harness"
HARNESS_TOKEN = "harness:"
# The one Architect page: the Architect's own Status Report, Hold, Decisions, and Activity, and each Session it runs.
ARCHITECT = bus.MAIN / "tmp" / "architect"
ARCHITECT_TOKEN = "architect:"
# The Roster name of the Architect's one long Session, the design talk with Sean; its pane gives the page's chip.
ARCHITECT_AGENT = "architect"
ARCHETYPES = ROOT / "archetypes"
DEFAULTS = {"gate_model": "typesafe/jev-router", "threshold": 0.85}
REPORT_STATES = ("working", "blocked", "done", "abandoned")
FINAL_STATES = reports.FINAL_STATES
# An Effort with no Journal entry or Status Report for this long, and not done or abandoned, is stalled.
STALL_HOURS = 6


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# Herdr's rule for an agent name, which it checks only once the agent's pane exists: a lowercase letter first, then
# lowercase letters, digits, - or _, 1 to NAME_LIMIT characters in all.
NAME_LIMIT = 32
NAME_RULE = re.compile(rf"[a-z][a-z0-9_-]{{0,{NAME_LIMIT - 1}}}")


def _joined(*parts: str) -> str:
    name = re.sub(r"[^a-z0-9_-]+", "-", "-".join(parts).lower()).strip("-")
    return name if name[:1].isalpha() else "a" + name


def agent_name(*parts: str) -> str:
    return _joined(*parts)[:NAME_LIMIT].rstrip("-")


def fitted_name(*parts: str) -> str:
    """The parts as an agent name, shortened to fit Herdr deterministically when too long: a prefix and four hex digits of
    a hash of the whole, so two long names sharing a prefix still differ."""
    name = _joined(*parts)
    if len(name) <= NAME_LIMIT:
        return name
    return f"{name[:NAME_LIMIT - 5].rstrip('-_')}-{hashlib.sha1(name.encode()).hexdigest()[:4]}"


def check_name(name: str) -> str:
    """Refuse a name Herdr would refuse, before anything is set up for the agent; every place that sets one up asks here."""
    if not NAME_RULE.fullmatch(name or ""):
        raise SystemExit(f"agent name {name!r} breaks Herdr's rule: a lowercase letter first, then lowercase letters, digits, "
                         f"- or _, 1 to {NAME_LIMIT} characters ({len(name or '')} given); pass a name that fits")
    return name


def headline(item: dict) -> str:
    who = " · ".join(filter(None, [item.get("repo"), item.get("agent")]))
    about = item.get("about", "")
    return f"{who}: {about}" if who and about else who or about


def fresh(settings: dict, **extra) -> dict:
    return {"settings": settings, "roster": {}, "pending": {}, "ids": 0, **extra}


class Effort:
    def __init__(self, slug: str, dir: Path | None = None, key: list[str] | None = None):
        self.slug = slug
        self.dir = dir or EFFORTS / slug
        # Where this Effort's state sits in the bus.
        self.key = key or ["efforts", slug]

    @property
    def token(self) -> str:
        # What Effort.current takes back: the slug, or the prefixed form for a Maintenance Effort or the Harness page.
        return {"maintenance": MAINTENANCE_PREFIX + self.slug, "harness": HARNESS_TOKEN, "architect": ARCHITECT_TOKEN, "overwatch": ""}.get(self.key[0], self.slug)

    def _ensure(self, settings: dict) -> bool:
        self.dir.mkdir(parents=True, exist_ok=True)
        # Every /state request reaches here, often at once, so creating the state is one op that only the first caller wins.
        return bus.ensure(self.key, fresh(settings))

    @classmethod
    def overwatch(cls) -> "Effort":
        effort = cls("overwatch", OVERWATCH, ["overwatch"])
        effort._ensure({"slug": "overwatch", "created": now(), **DEFAULTS})
        return effort

    @classmethod
    def harness(cls) -> "Effort":
        effort = cls("harness", HARNESS, ["harness"])
        if effort._ensure({"slug": "harness", "kind": "harness", "created": now(), **DEFAULTS}):
            effort.log("created", kind="harness")
        return effort

    @classmethod
    def architect(cls) -> "Effort":
        effort = cls("architect", ARCHITECT, ["architect"])
        if effort._ensure({"slug": "architect", "kind": "architect", "created": now(), **DEFAULTS}):
            effort.log("created", kind="architect")
        return effort

    @classmethod
    def every(cls) -> list["Effort"]:
        # Every page with a Roster: Efforts, Maintenance Efforts, the Overwatcher's, the Harness page, and the Architect page.
        return ([cls(s) for s in cls.all()] + [cls.maintenance(s) for s in cls.maintenance_all()]
                + [cls.overwatch(), cls.harness(), cls.architect()])

    @classmethod
    def maintenance(cls, slug: str) -> "Effort":
        """An existing Maintenance Effort; refused, naming the real ones, when there is none (pages.py)."""
        return cls(slug, MAINTENANCE / slug, ["maintenance", slug]).known()

    @classmethod
    def open_maintenance(cls, slug: str) -> "Effort":
        """A Plan's Maintenance Effort, made the first time a piece is routed to the Maintainer: the one place one is made."""
        effort = cls(slug, MAINTENANCE / slug, ["maintenance", slug])
        if not effort.exists:
            if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", slug):
                raise SystemExit(f"Maintenance Effort {slug!r} must be lowercase letters, digits, and dashes")
            if effort._ensure({"slug": slug, "kind": "maintenance", "created": now(), **DEFAULTS}):
                effort.log("created", kind="maintenance")
        return effort

    def known(self) -> "Effort":
        if not self.exists:
            try:
                bus.call("page.known", token=self.token)
            except bus.Refused as e:
                raise SystemExit(str(e)) from None
        return self

    @staticmethod
    def maintenance_all() -> list[str]:
        return bus.keys(["maintenance"])

    @property
    def exists(self) -> bool:
        return bus.read([*self.key, "settings"]) is not None

    @property
    def is_maintenance(self) -> bool:
        return self.settings.get("kind") == "maintenance"

    @property
    def worker_role(self) -> str:
        """The Roster role an agent spawned or attached here gets when none is named: every worker on the Harness page is a Harness Agent."""
        return "harness" if self.key[0] == "harness" else "dev"

    @classmethod
    def current(cls, slug: str | None = None) -> "Effort":
        slug = slug or os.environ.get("COORD_EFFORT")
        if not slug:
            return cls.overwatch()
        if slug == HARNESS_TOKEN:
            return cls.harness()
        if slug == ARCHITECT_TOKEN:
            return cls.architect()
        if slug.startswith(MAINTENANCE_PREFIX):
            return cls.maintenance(slug[len(MAINTENANCE_PREFIX):])
        return cls(slug).known()

    @classmethod
    def create(cls, slug: str, archetype: str) -> "Effort":
        effort = cls(slug)
        if effort.exists:
            raise SystemExit(f"Effort {slug} already exists")
        source = ARCHETYPES / archetype
        if not source.is_dir():
            raise SystemExit(f"no Archetype named {archetype} in {ARCHETYPES}")
        effort.dir.mkdir(parents=True, exist_ok=True)
        for name in ("orders.md", "policy.md"):
            if (source / name).exists():
                shutil.copy(source / name, effort.dir / name)
        lineup = source / "lineup.json"
        precedents = source / "precedents.jsonl"
        if not bus.ensure(effort.key, fresh(
            {"slug": slug, "archetype": archetype, "created": now(), **DEFAULTS},
            lineup=json.loads(lineup.read_text()) if lineup.exists() else [],
            precedents=[json.loads(line) for line in precedents.read_text().splitlines() if line.strip()] if precedents.exists() else [],
        )):
            raise SystemExit(f"Effort {slug} already exists")
        effort.lessons_file()
        effort.log("created", archetype=archetype)
        return effort

    def lessons_file(self) -> Path:
        path = self.dir / "CLAUDE.md"
        if not path.exists():
            path.write_text(f"# Effort {self.slug}\n\nLessons that apply only to this Effort. Lessons for every Coordinator go to the Overwatcher.\n")
        return path

    @staticmethod
    def all() -> list[str]:
        return bus.keys(["efforts"])

    def get(self, name: str, default=None):
        return bus.read([*self.key, name], default)

    def put(self, name: str, value) -> None:
        bus.write([*self.key, name], value)

    @property
    def settings(self) -> dict:
        return self.get("settings", {})

    def update_settings(self, **changes) -> None:
        bus.merge([*self.key, "settings"], changes)

    @property
    def roster(self) -> dict[str, dict]:
        return self.get("roster", {})

    def enlist(self, name: str, **entry) -> None:
        bus.merge([*self.key, "roster", name], {**entry, "joined": now()})
        self.log("enlisted", agent=name, **entry)

    def update_member(self, name: str, **changes) -> None:
        try:
            bus.merge([*self.key, "roster", name], changes, exists=True)
        except bus.Refused:
            raise KeyError(name) from None

    def discharge(self, name: str) -> None:
        entry = bus.remove([*self.key, "roster"], name)
        if entry is None:
            return
        self.log("discharged", agent=name, pane_id=entry.get("pane_id"))

    def log(self, event: str, **data) -> None:
        bus.append([*self.key, "journal"], {"at": now(), "event": event, **data})

    def pause(self, on: bool = True) -> dict:
        # The one way an Effort is paused or resumed, from `coord pause` or the Web Page: the bus op decides who may.
        result = bus.call("pause", effort=self.token, on=on)
        self.log("paused" if on else "resumed")
        return result

    def journal(self, limit: int) -> list[dict]:
        return bus.tail([*self.key, "journal"], limit)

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
        return self.get("precedents", [])

    def add_precedent(self, category: str, request: str, draft: str, answer: str, agreed: bool) -> None:
        entry = {"at": now(), "category": category, "request": request, "draft": draft, "answer": answer, "agreed": agreed}
        bus.append([*self.key, "precedents"], entry)
        self.log("precedent", category=category, agreed=agreed)

    @property
    def pending(self) -> dict[str, dict]:
        return self.get("pending", {})

    def add_pending(self, background: str, **item) -> str:
        # Ids never repeat within an effort, since chat questions name their decision by id.
        # Refused without a background, or on a page whose latest report is done or abandoned (reports.py).
        try:
            pid = bus.call("decision.add", key=self.key, item={"at": now(), "background": background, **item})
        except bus.Refused as e:
            raise SystemExit(str(e)) from None
        self.log("escalated", id=pid, **item)
        return pid

    def add_to_thread(self, pid: str, sender: str, text: str) -> dict:
        try:
            bus.append([*self.key, "pending", pid, "thread"], {"at": now(), "from": sender, "text": text}, exists=True)
        except bus.Refused:
            raise SystemExit(f"no pending question {pid}") from None
        self.log("thread", id=pid, sender=sender, text=text)
        return self.pending[pid]

    def pop_pending(self, pid: str, outcome: str | None = None) -> dict:
        item = bus.remove([*self.key, "pending"], pid)
        if item is None:
            raise SystemExit(f"no pending question {pid}")
        bus.append([*self.key, "resolved"], {"id": pid, **item, "resolved": now(), "outcome": outcome})
        return item

    def resolved(self, limit: int) -> list[dict]:
        return bus.tail([*self.key, "resolved"], limit)

    def reports(self, limit: int) -> list[dict]:
        return bus.tail([*self.key, "reports"], limit)

    def open_decisions(self) -> list[dict]:
        """Every Decision still open on this page, answered or not, by id and question."""
        return reports.open_decisions(self.pending)

    def unsettled(self, state: str) -> str | None:
        """Why a Status Report in this state would be refused (done over an open Decision on this page), or None."""
        return reports.refusal(state, self.pending)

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
        try:
            entry = bus.call("report.add", key=self.key, entry=entry)
        except bus.Refused as e:
            raise SystemExit(str(e)) from None
        self.log("report", state=state, **({"closed": entry["closed"]} if entry.get("closed") else {}))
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
        for file in ("orders.md", "policy.md"):
            if (self.dir / file).exists():
                shutil.copy(self.dir / file, target / file)
        (target / "precedents.jsonl").write_text("".join(json.dumps(p) + "\n" for p in self.precedents()))
        keep = ("repo", "mode", "role", "kind", "brief")
        lineup = [{"name": n, **{k: v for k, v in e.items() if k in keep}} for n, e in self.roster.items()]
        (target / "lineup.json").write_text(json.dumps(lineup, indent=2) + "\n")
        self.log("archetype_saved", archetype=name)
        return target
