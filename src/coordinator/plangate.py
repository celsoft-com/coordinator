"""Plan gate: a new Plan is handed off or routed only once the Architect has accepted it as it stands.

The Architect's verdicts on a Plan are bus state (`plans.<slug>.reviews`), recorded only through `plan.review`, each with a
digest of the Plan as it was judged. `plan.gate` says where a Plan stands: accepted (its latest review accepts it and it has
not changed since), changes asked, changed since it was accepted, not reviewed, or handed off before the gate existed (a
`handed-off` entry in its bus log that names no review), which alone lets the Plans already executing go on.
"""
import hashlib
import json

from coordinator.bus import Refused, op

VERDICTS = ("accepted", "changes")
# What a Plan gathers after its review (status, handoff time, lessons, routing) is never part of what the Architect judged.
BOOKKEEPING = ("status", "handed_off", "lessons")
PIECE_BOOKKEEPING = ("routed_to", "routed")
# The states under which a Plan may be handed off or routed.
PASSES = ("accepted", "grandfathered")


def stamp() -> str:
    from coordinator.effort import now
    return now()


def digest(plan: dict) -> str:
    """The Plan's content as the Architect judges it, as a short hash."""
    content = {k: v for k, v in plan.items() if k not in BOOKKEEPING}
    content["pieces"] = [{k: v for k, v in p.items() if k not in PIECE_BOOKKEEPING} if isinstance(p, dict) else p
                         for p in plan.get("pieces") or []]
    return hashlib.sha256(json.dumps(content, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]


def record(state: dict, slug: str) -> dict:
    return state.get("plans", {}).get(slug) or {}


@op("plan.review")
def _review(state, caller, slug, verdict, note, digest):
    """Record the Architect's verdict on a Plan as it stands: accepted, or changes asked, with why."""
    if caller and caller["role"] != "architect":
        raise Refused("only the Architect reviews a Plan")
    if verdict not in VERDICTS:
        raise Refused(f"a verdict is {' or '.join(VERDICTS)}, not {verdict!r}")
    if not str(note).strip():
        raise Refused("a review says why, in a note")
    reviews = state.setdefault("plans", {}).setdefault(slug, {}).setdefault("reviews", [])
    entry = {"id": f"v{len(reviews) + 1}", "at": stamp(), "by": (caller or {}).get("id") or "system",
             "verdict": verdict, "note": note, "digest": digest}
    reviews.append(entry)
    return entry


@op("plan.gate", writes=False)
def _gate(state, caller, slug, digest):
    """Where a Plan stands with the Architect: its state, its reviews, the latest, and why it may or may not go on."""
    plan = record(state, slug)
    reviews = plan.get("reviews", [])
    last = reviews[-1] if reviews else None
    if any(e.get("event") == "handed-off" and "review" not in e for e in plan.get("log", [])):
        found = ("grandfathered", "handed off before the Plan gate, so it goes on without the Architect's review")
    elif not last:
        found = ("unreviewed", "the Architect has not reviewed this Plan; send it to the Architect (mcp__bus__send to architect) to judge")
    elif last["verdict"] == "changes":
        found = ("changes", f"the Architect asked for changes in review {last['id']}: {last['note']}; revise it and send it to the Architect again")
    elif last["digest"] != digest:
        found = ("changed", f"the Plan changed after the Architect accepted it in review {last['id']}; send it to the Architect again")
    else:
        found = ("accepted", f"accepted by the Architect in review {last['id']}: {last['note']}")
    return {"state": found[0], "why": found[1], "review": last, "reviews": reviews}
