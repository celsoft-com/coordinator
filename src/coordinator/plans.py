import json
import re
from pathlib import Path

from coordinator.effort import ROOT, agent_name, now

PLANS = ROOT / "tmp" / "plans"
STATUSES = ("draft", "handed-off", "executing", "done")
KINDS = ("system", "repo")
LISTS = ("goals", "pieces", "questions", "risks", "lessons")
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
    plan = {"slug": slug, "title": title, "status": "draft", "created": now(), "problem": "", "design": "", **{k: [] for k in LISTS}}
    write(slug, plan)
    return plan


def read(slug: str) -> dict:
    path = folder(slug) / "plan.json"
    if not path.exists():
        raise PlanError(f"no Plan named {slug}")
    return json.loads(path.read_text())


def write(slug: str, plan: dict) -> None:
    (folder(slug) / "plan.json").write_text(json.dumps(plan, indent=2, ensure_ascii=False) + "\n")


def session(slug: str) -> dict:
    path = folder(slug) / "session.json"
    return json.loads(path.read_text()) if path.exists() else {}


def update_session(slug: str, **changes) -> None:
    (folder(slug) / "session.json").write_text(json.dumps({**session(slug), **changes}, indent=2) + "\n")


def log(slug: str, event: str, **data) -> None:
    with (folder(slug) / "log.jsonl").open("a") as f:
        f.write(json.dumps({"at": now(), "event": event, **data}, ensure_ascii=False) + "\n")


def problems(plan: dict) -> list[str]:
    found = []
    if plan.get("status") not in STATUSES:
        found.append(f"status must be one of {', '.join(STATUSES)}")
    for key in ("title", "problem", "design"):
        if not isinstance(plan.get(key), str):
            found.append(f"{key} must be text")
    for key in LISTS:
        if not isinstance(plan.get(key), list):
            found.append(f"{key} must be a list")
    if found:
        return found
    if not all(isinstance(g, str) for g in plan["goals"] + plan["risks"]):
        found.append("goals and risks are lists of text")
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
        if not p.get("title") or not p.get("detail"):
            found.append(f"piece {p.get('id')}: needs a title and detail")
    for q in plan["questions"]:
        if not isinstance(q, dict) or not q.get("id") or not q.get("text"):
            found.append("every question is an object with an id and text")
    return found


def ready(plan: dict) -> list[str]:
    found = problems(plan)
    if found:
        return found
    if not plan["problem"] or not plan["design"] or not plan["goals"] or not plan["pieces"]:
        found.append("a Plan ready for handoff has a problem, goals, a design, and at least one piece")
    open_qs = [q["id"] for q in plan["questions"] if not q.get("answer")]
    if open_qs:
        found.append(f"open questions must be answered first: {', '.join(open_qs)}")
    return found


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


def handoff(slug: str) -> dict:
    plan = read(slug)
    if found := ready(plan):
        raise PlanError("not ready for handoff: " + "; ".join(found))
    plan.update(status="handed-off", handed_off=now())
    write(slug, plan)
    log(slug, "handed-off")
    kinds = [p["kind"] for p in plan["pieces"]]
    return {"system": kinds.count("system"), "repo": kinds.count("repo")}


def piece(slug: str, pid: str) -> dict:
    found = next((p for p in read(slug)["pieces"] if p["id"] == pid), None)
    if not found:
        raise PlanError(f"Plan {slug} has no piece {pid}")
    return found


def orders(slug: str, pid: str) -> str:
    plan, p = read(slug), piece(slug, pid)
    risks = "".join(f"\n- {r}" for r in plan["risks"])
    return (
        f"# {p['title']}\n\nFrom Plan {slug} ({plan['title']}), piece {pid}"
        + (f", in repo {p['repo']}" if p.get("repo") else "")
        + f".\n\n{p['detail']}\n\n## Why\n{plan['problem']}\n\n## Design\n{plan['design']}"
        + (f"\n\n## Risks{risks}" if risks else "")
        + f"\n\nThe full Plan is tmp/plans/{slug}/plan.json in the coordinator repo."
    )


def routed(slug: str, pid: str, to: str) -> None:
    plan = read(slug)
    for p in plan["pieces"]:
        if p["id"] == pid:
            p.update(routed_to=to, routed=now())
    if plan["status"] == "handed-off":
        plan["status"] = "executing"
    write(slug, plan)
    log(slug, "routed", piece=pid, to=to)
