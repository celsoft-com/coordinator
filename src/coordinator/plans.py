import json
import re
from pathlib import Path

from coordinator import bus, plangate
from coordinator.effort import ROOT, agent_name, now

PLANS = ROOT / "tmp" / "plans"
STATUSES = ("draft", "handed-off", "executing", "done")
KINDS = ("system", "repo")
TEXTS = ("title", "problem", "behavior")
LISTS = ("designs", "pieces", "questions", "lessons")
# Sean (Plan architect, q5): a Plan is behavior only; the Architect decides layers, owners, roles, state, and interfaces.
# Outcomes are `behavior`; these lists of text are optional, so a Plan written before them reads unchanged.
BEHAVIOR = ("failures", "constraints", "non_goals")
# The design fields older Plans held; they still load and show, but a Planner never saves one with text in it.
DESIGN = ("approach", "limitations", "details")
KEYS = {"slug", "status", "created", "handed_off", *TEXTS, *LISTS, *BEHAVIOR, *DESIGN}
PIECE_KEYS = {"id", "title", "kind", "repo", "delivers", "status", "routed_to", "routed"}
TO_OW = "PLAN>OW: "
FROM_OW = "OW>PLAN: "


class PlanError(ValueError):
    pass


def name(slug: str) -> str:
    return agent_name("planner", slug)


def folder(slug: str) -> Path:
    return PLANS / slug


def all_slugs() -> list[str]:
    return sorted(p.parent.name for p in PLANS.glob("*/plan.json")) if PLANS.is_dir() else []


def create(slug: str, title: str) -> dict:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", slug):
        raise PlanError(f"plan slug {slug!r} must be lowercase letters, digits, and dashes")
    if (folder(slug) / "plan.json").exists():
        raise PlanError(f"Plan {slug} already exists; `coord plan resume {slug}` reopens it")
    folder(slug).mkdir(parents=True)
    plan = {"slug": slug, "title": title, "status": "draft", "created": now(), "problem": "", "behavior": "", **{k: [] for k in BEHAVIOR + LISTS}}
    write(slug, plan)
    return plan


def read(slug: str) -> dict:
    path = folder(slug) / "plan.json"
    if not path.exists():
        raise PlanError(f"no Plan named {slug}")
    return upgrade(json.loads(path.read_text()))


def upgrade(plan: dict) -> dict:
    # Plans written before a Plan became a brief PRD used goals, design, risks, and piece detail; read them in the new shape.
    if "design" in plan and "approach" not in plan:
        plan["approach"] = plan.pop("design")
    if "goals" in plan and "behavior" not in plan:
        goals = plan.pop("goals")
        plan["behavior"] = "\n".join(f"- {g}" for g in goals) if isinstance(goals, list) else goals
    if "risks" in plan and "details" not in plan:
        risks = plan.pop("risks")
        plan["details"] = [f"Risk: {r}" for r in risks] if isinstance(risks, list) else risks
    plan.setdefault("limitations", [])
    plan.setdefault("designs", [])
    for p in plan.get("pieces", []) if isinstance(plan.get("pieces"), list) else []:
        if isinstance(p, dict) and "detail" in p and "delivers" not in p:
            p["delivers"] = p.pop("detail")
    return plan


def write(slug: str, plan: dict) -> None:
    (folder(slug) / "plan.json").write_text(json.dumps(plan, indent=2, ensure_ascii=False) + "\n")


def session(slug: str) -> dict:
    return bus.read(["plans", slug, "session"], {})


def update_session(slug: str, **changes) -> None:
    bus.merge(["plans", slug, "session"], changes)


def log(slug: str, event: str, **data) -> None:
    bus.append(["plans", slug, "log"], {"at": now(), "event": event, **data})


def history(slug: str, limit: int = 10**6) -> list[dict]:
    return bus.tail(["plans", slug, "log"], limit)


def problems(plan: dict) -> list[str]:
    found = []
    if plan.get("status") not in STATUSES:
        found.append(f"status must be one of {', '.join(STATUSES)}")
    for key in TEXTS:
        if not isinstance(plan.get(key), str):
            found.append(f"{key} must be text")
    for key in LISTS:
        if not isinstance(plan.get(key), list):
            found.append(f"{key} must be a list")
    if found:
        return found
    for key in BEHAVIOR + DESIGN[1:]:
        if not isinstance(plan.get(key, []), list) or not all(isinstance(d, str) for d in plan.get(key, [])):
            found.append(f"{key} is a list of text")
    if not isinstance(plan.get("approach", ""), str):
        found.append("approach must be text")
    ids = [p.get("id") for p in plan["pieces"] if isinstance(p, dict)]
    if len(ids) != len(plan["pieces"]) or len(set(ids)) != len(ids) or not all(isinstance(i, str) and i for i in ids):
        found.append("every piece is an object with a unique text id")
    for p in plan["pieces"]:
        if not isinstance(p, dict):
            continue
        if p.get("kind") not in KINDS:
            found.append(f"piece {p.get('id')}: kind must be system or repo")
        if p.get("kind") == "repo" and not p.get("repo"):
            found.append(f"piece {p.get('id')}: a repo piece names its target repo")
        if not p.get("title") or not p.get("delivers"):
            found.append(f"piece {p.get('id')}: needs a title and what it delivers")
    for d in plan["designs"]:
        if not isinstance(d, dict) or not d.get("title") or not re.match(r"https://", str(d.get("url", ""))):
            found.append("every design is an object with a title and an https url")
    for q in plan["questions"]:
        if not isinstance(q, dict) or not q.get("id") or not q.get("text"):
            found.append("every question is an object with an id and text")
    return found


# Sean: "the plan is way too verbose." A hard cap, refused when a Planner saves plan.json and at handoff; Plans saved before it still load and show.
CAP_BULLETS = 5
CAP_WORDS = 20
SECTIONS = ("problem", "behavior", *BEHAVIOR, *DESIGN)
MARKER = re.compile(r"^\s*(?:[-*\u2022]|\d+[.)])\s+")
SENTENCE_END = re.compile(r"[.!?][\"')\]]*\s+(?=[A-Z0-9\"'(])")


def bullets(plan: dict, key: str) -> list[str]:
    value = plan.get(key)
    lines = value.splitlines() if isinstance(value, str) else [str(v) for v in value] if isinstance(value, list) else []
    return [MARKER.sub("", line).strip() for line in lines if line.strip()]


def bullet_cuts(where: str, text: str) -> list[str]:
    found = []
    if SENTENCE_END.search(text):
        found.append(f"{where} is more than one sentence, split it or cut to one")
    if (words := len(text.split())) > CAP_WORDS:
        found.append(f"{where} has {words} words, cut {words - CAP_WORDS} to fit {CAP_WORDS}")
    return found


def too_long(plan: dict) -> list[str]:
    found = []
    for key in SECTIONS:
        items = bullets(plan, key)
        if len(items) > CAP_BULLETS:
            found.append(f"{key} has {len(items)} bullets, cut {len(items) - CAP_BULLETS} to fit {CAP_BULLETS}")
        for n, text in enumerate(items, 1):
            found += bullet_cuts(f"{key} bullet {n} (\"{' '.join(text.split()[:5])} ...\")", text)
    for p in plan.get("pieces") or []:
        if not isinstance(p, dict):
            continue
        delivers = str(p.get("delivers", ""))
        if "\n" in delivers.strip():
            found.append(f"piece {p.get('id')}: delivers is more than one line, make it one")
        found += bullet_cuts(f"piece {p.get('id')} delivers", " ".join(delivers.split()))
    return found


def save_refusal(text: str) -> str:
    """Why a Planner may not save this plan.json text, or "" when it may."""
    try:
        plan = upgrade(json.loads(text))
    except (ValueError, AttributeError, TypeError) as e:
        return f"plan.json must be a valid JSON object ({e}); nothing was saved."
    if found := too_long(plan):
        return (f"Plan over the hard cap ({CAP_BULLETS} bullets per section, one sentence of at most {CAP_WORDS} words each, "
                "one line per piece); nothing was saved. Cut: " + "; ".join(found))
    if found := design_fields(plan):
        return ("A Plan states behavior only: outcomes (behavior), failures, constraints, non_goals, and questions; "
                "the Architect decides the design. Nothing was saved. Remove: " + "; ".join(found))
    return ""


def design_fields(plan: dict) -> list[str]:
    """What in the Plan is design or implementation rather than behavior: a design field with text, or a field no Plan has."""
    found = [f"{key} (design is the Architect's)" for key in DESIGN if plan.get(key)]
    found += [f"{key} (not a Plan field)" for key in sorted(set(plan) - KEYS)]
    for p in plan.get("pieces") or []:
        if isinstance(p, dict) and (extra := sorted(set(p) - PIECE_KEYS)):
            found.append(f"piece {p.get('id')}: {', '.join(extra)} (a piece is a title, a kind, a repo, and what it delivers)")
    return found


def ready(plan: dict) -> list[str]:
    found = problems(plan)
    if found:
        return found
    if not plan["problem"] or not plan["behavior"] or not plan["pieces"]:
        found.append("a Plan ready for handoff has a problem, its outcomes (behavior), and at least one piece")
    found += [f"not behavior: {c}" for c in design_fields(plan)]
    open_qs = [q["id"] for q in plan["questions"] if not q.get("answer")]
    if open_qs:
        found.append(f"open questions must be answered first: {', '.join(open_qs)}")
    return found + [f"too long: {c}" for c in too_long(plan)]


def ask(slug: str, text: str) -> str:
    plan = read(slug)
    numbers = [int(q["id"][1:]) for q in plan["questions"] if re.fullmatch(r"q\d+", str(q.get("id")))]
    qid = f"q{max(numbers, default=0) + 1}"
    plan["questions"].append({"id": qid, "text": text, "asked": now()})
    write(slug, plan)
    log(slug, "asked", id=qid, text=text)
    return qid


def answer(slug: str, qid: str, text: str) -> None:
    plan = read(slug)
    question = next((q for q in plan["questions"] if q.get("id") == qid), None)
    if not question:
        raise PlanError(f"Plan {slug} has no question {qid}")
    question.update(answer=text, answered=now())
    write(slug, plan)
    log(slug, "answered", id=qid, text=text)


def add_lesson(slug: str, text: str) -> None:
    plan = read(slug)
    plan["lessons"].append({"at": now(), "text": text})
    write(slug, plan)
    log(slug, "lesson", text=text)


def gate(slug: str, plan: dict) -> dict:
    """Where the Plan stands with the Architect (plangate.py): state, why, its reviews, and the latest."""
    return bus.call("plan.gate", slug=slug, digest=plangate.digest(plan))


def accepted(slug: str, plan: dict) -> dict:
    """The Architect's acceptance a new Plan goes on under; PlanError, saying why, when it has none."""
    found = gate(slug, plan)
    if found["state"] not in plangate.PASSES:
        raise PlanError(f"Plan {slug} is not accepted: {found['why']}")
    return found


def blockers(slug: str, plan: dict) -> list[str]:
    found = ready(plan)
    try:
        accepted(slug, plan)
    except PlanError as e:
        found.append(str(e))
    return found


def review(slug: str, verdict: str, note: str) -> dict:
    """Record the Architect's verdict on the Plan as it stands now."""
    entry = bus.call("plan.review", slug=slug, verdict=verdict, note=note, digest=plangate.digest(read(slug)))
    log(slug, "reviewed", review=entry["id"], verdict=verdict, note=note)
    return entry


def handoff(slug: str) -> dict:
    plan = read(slug)
    if found := blockers(slug, plan):
        raise PlanError("not ready for handoff: " + "; ".join(found))
    passed = accepted(slug, plan)
    plan.update(status="handed-off", handed_off=now())
    write(slug, plan)
    # The review it passed on; an entry naming none is a handoff from before the gate (plangate.py).
    log(slug, "handed-off", review=(passed["review"] or {}).get("id") if passed["state"] == "accepted" else None)
    kinds = [p["kind"] for p in plan["pieces"]]
    return {"system": kinds.count("system"), "repo": kinds.count("repo")}


def piece(slug: str, pid: str) -> dict:
    found = next((p for p in read(slug)["pieces"] if p["id"] == pid), None)
    if not found:
        raise PlanError(f"Plan {slug} has no piece {pid}")
    return found


# Each section of a Plan with its heading, in the order the Web Page and Orders show them; an older Plan's design fields last.
HEADINGS = (
    ("problem", "Why"), ("behavior", "How Sean wants it to work"), ("failures", "When things go wrong"),
    ("constraints", "Sean's constraints"), ("non_goals", "Non-goals"),
    ("approach", "Approach (older Plan)"), ("limitations", "Current limitations (older Plan)"), ("details", "Key details (older Plan)"),
)


def sections(plan: dict) -> list[tuple[str, str | list[str]]]:
    """The Plan's non-empty sections as (heading, text or list of text)."""
    return [(heading, plan[key]) for key, heading in HEADINGS if plan.get(key)]


def orders(slug: str, pid: str) -> str:
    plan, p = read(slug), piece(slug, pid)
    body = "".join(f"\n\n## {heading}\n" + (value if isinstance(value, str) else "\n".join(f"- {v}" for v in value))
                   for heading, value in sections(plan))
    return (
        f"# {p['title']}\n\nFrom Plan {slug} ({plan['title']}), piece {pid}"
        + (f", in repo {p['repo']}" if p.get("repo") else "")
        + f".\n\n## What it delivers\n{p['delivers']}" + body
        + ("\n\n## Designs" + "".join(f"\n- {d['title']}: {d['url']}" for d in plan["designs"]) if plan["designs"] else "")
        + "\n\nThe Plan states behavior, not design: the design is the Architect's, in DESIGN.md; work out the implementation "
        + "yourself, within it and Sean's constraints above."
        + f"\nThe full Plan is tmp/plans/{slug}/plan.json in the coordinator repo."
    )


def target(slug: str, to: str) -> tuple[str, str]:
    # Where a routed piece went, as (kind, slug): the Plan's Maintenance Effort, or an Effort.
    return ("maintenance", slug) if to == "maintainer" else ("effort", to.removeprefix("new:"))


def targets(plan: dict) -> list[tuple[str, str]]:
    found = []
    for p in plan["pieces"]:
        if p.get("routed_to") and (t := target(plan["slug"], p["routed_to"])) not in found:
            found.append(t)
    return found


def routed(slug: str, pid: str, to: str) -> None:
    plan = read(slug)
    for p in plan["pieces"]:
        if p["id"] == pid:
            p.update(routed_to=to, routed=now())
    if plan["status"] == "handed-off":
        plan["status"] = "executing"
    write(slug, plan)
    log(slug, "routed", piece=pid, to=to)
