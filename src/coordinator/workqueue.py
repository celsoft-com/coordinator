"""A lead's Work Queue on the bus: the pieces it has to build, in order, word for word as they were routed.

The queue lived in a Maintainer's scratchpad until 2026-11-01, where a fresh Session could not find it (FAILURES.md). Here it is
bus state, so a fresh Session and the Web Page read the same thing. One list holds every lead's items; a lead's queue is its
items in list order. Order is kept in priority bands: quality (the Web Page's truth and the cost of work in tokens and
time, DESIGN.md gap 17), then the bus, then the rest of the Web Page, then everything else (Sean's standing order): a new
item goes to the end of its band, and a move never crosses a band, so a change of priority is its own step. While Sean's
freeze holds (bus state, `work_freeze`), an item in the last band, new features, never starts.
An item is queued, held with a reason, running with its worker, landed once its worker's branch lands, or closed with why
when it ends without a land (nothing to fix, a retired worker, work no longer wanted).
"""
import re

from coordinator.bus import Refused, op
from coordinator.effort import MAINTENANCE_PREFIX, NAME_LIMIT, fitted_name
from coordinator.pages import require

PRIORITIES = ("quality", "bus", "web", "other")
FROZEN = "other"
STATES = ("queued", "held", "running", "landed", "closed")
OPEN = ("queued", "held", "running")


def stamp() -> str:
    from coordinator.effort import now
    return now()


def token(effort: str, role: str | None) -> str:
    # The Maintainer's items belong to Maintenance Efforts, which it names by slug as every bus tool of its does.
    return f"maintenance:{effort}" if role == "maintainer" and ":" not in effort else effort


def name(piece: str) -> str:
    """The piece as a branch and agent name part: lowercase words joined by hyphens."""
    return re.sub(r"[^a-z0-9]+", "-", piece.lower()).strip("-") or "piece"


def worker_name(effort: str, piece: str) -> str | None:
    """The worker name work start gives a Maintenance Effort's item by default, <slug>-<piece>, fitted to Herdr's limit;
    None for any other Effort, whose worker spawn names."""
    if not effort.startswith(MAINTENANCE_PREFIX):
        return None
    return fitted_name(effort.removeprefix(MAINTENANCE_PREFIX), name(piece))


def name_warning(effort: str, piece: str) -> str | None:
    whole = worker_name(effort, piece) and f"{effort.removeprefix(MAINTENANCE_PREFIX)}-{name(piece)}"
    if not whole or len(whole) <= NAME_LIMIT:
        return None
    return (f"the default worker name {whole} is {len(whole)} characters, over Herdr's {NAME_LIMIT}: work start shortens it "
            f"to {worker_name(effort, piece)}, or pass work start's name")


def items(state: dict) -> list[dict]:
    return state.setdefault("work", [])


def find(state: dict, item_id: str) -> dict:
    found = next((i for i in items(state) if i["id"] == item_id), None)
    if not found:
        raise Refused(f"no work item {item_id}")
    return found


def may(caller: dict | None, item: dict) -> None:
    # Sean and the system's own processes (no identity), the Overwatcher, and the item's own lead change it.
    if caller and caller["role"] != "overwatch" and caller["id"] != item["lead"]:
        raise Refused(f"{item['id']} is in {item['lead']}'s queue; only it or the Overwatcher changes it")


def rank(item: dict) -> int:
    return PRIORITIES.index(item["priority"])


def queue(state: dict, lead: str) -> list[dict]:
    """One lead's open items, in order."""
    return [i for i in items(state) if i["lead"] == lead and i["state"] in OPEN]


def place(state: dict, item: dict) -> None:
    """Put an item at the end of its priority band in its lead's queue."""
    everything = items(state)
    if item in everything:
        everything.remove(item)
    after = [n for n, i in enumerate(everything) if i["lead"] == item["lead"] and i["state"] in OPEN and rank(i) <= rank(item)]
    before = [n for n, i in enumerate(everything) if i["lead"] == item["lead"] and i["state"] in OPEN and rank(i) > rank(item)]
    everything.insert(after[-1] + 1 if after else before[0] if before else len(everything), item)


def shown(state: dict, item: dict) -> dict:
    mine = queue(state, item["lead"])
    return {**item, **({"position": mine.index(item) + 1} if item in mine else {})}


@op("work.add")
def _add(state, caller, effort, piece, text, priority="other", lead=None, note=None):
    """Add a piece to a lead's queue, at the end of its priority band. The same piece for the same lead and Effort, still
    open, is never added twice: it is returned as it is, so routing a piece again or moving a queue on twice changes nothing."""
    if priority not in PRIORITIES:
        raise Refused(f"priority is one of {', '.join(PRIORITIES)}")
    if not text.strip():
        raise Refused("a work item carries its piece's text word for word")
    lead = lead or (caller or {}).get("id")
    if not lead:
        raise Refused("name the lead whose queue this goes in")
    if caller and caller["role"] != "overwatch" and lead != caller["id"]:
        raise Refused("you add only to your own queue; the Overwatcher adds to any lead's")
    role = state.get("agents", {}).get(lead, {}).get("role") or ("maintainer" if lead == "maintainer" else None)
    effort = token(effort, role)
    require(state, effort)
    if same := next((i for i in queue(state, lead) if i["effort"] == effort and i["piece"] == piece), None):
        return {**shown(state, same), "exists": True}
    n = state["work_ids"] = state.get("work_ids", 0) + 1
    item = {"id": f"k{n}", "lead": lead, "effort": effort, "piece": piece, "text": text, "priority": priority, "state": "queued",
            "added": stamp(), "by": (caller or {}).get("id") or "system", "notes": []}
    if note:
        item["notes"].append({"at": item["added"], "by": item["by"], "text": note})
    place(state, item)
    warning = name_warning(effort, piece)
    return {**shown(state, item), **({"warning": warning} if warning else {})}


@op("work.list", writes=False)
def _list(state, caller, lead=None, effort=None, all=False):
    """A lead's queue in order (the caller's own by default; every lead's for Sean and the system), or one Effort's items."""
    lead = lead or (caller or {}).get("id")
    found = [i for i in items(state) if (not lead or i["lead"] == lead) and (not effort or i["effort"] == effort)
             and (all or i["state"] in OPEN)]
    return [shown(state, i) for i in found]


@op("work.get", writes=False)
def _get(state, caller, id):
    return shown(state, find(state, id))


@op("work.move")
def _move(state, caller, id, to=None, priority=None):
    """Change an item's priority (it goes to the end of its new band), or move it to a position in its lead's queue,
    inside its band."""
    item = find(state, id)
    may(caller, item)
    if item["state"] not in OPEN:
        raise Refused(f"{id} is {item['state']}")
    if priority:
        if priority not in PRIORITIES:
            raise Refused(f"priority is one of {', '.join(PRIORITIES)}")
        item["priority"] = priority
        place(state, item)
    if to is not None:
        mine = queue(state, item["lead"])
        band = [i for i in mine if i["priority"] == item["priority"]]
        first, last = mine.index(band[0]) + 1, mine.index(band[-1]) + 1
        if not first <= int(to) <= last:
            raise Refused(f"{id} is {item['priority']} priority, which holds positions {first} to {last}; change its priority to move it further")
        # The lead's items keep the slots they hold in the one list, and only their order among those slots changes.
        everything = items(state)
        slots = [everything.index(i) for i in mine]
        mine.remove(item)
        mine.insert(int(to) - 1, item)
        for slot, moved in zip(slots, mine):
            everything[slot] = moved
    return shown(state, item)


@op("work.hold")
def _hold(state, caller, id, reason=None, clear=False):
    """Hold an item for a named reason, or clear its Hold so it is queued again."""
    item = find(state, id)
    may(caller, item)
    if item["state"] not in OPEN:
        raise Refused(f"{id} is {item['state']}")
    if clear:
        if item["state"] != "held":
            raise Refused(f"{id} is {item['state']}, not held")
        item["state"] = "queued"
        item.pop("reason", None)
        return shown(state, item)
    if not (reason or "").strip():
        raise Refused("a Hold names its reason")
    if item.get("worker"):
        item["notes"].append({"at": stamp(), "by": (caller or {}).get("id") or "system", "text": f"held while {item['worker']} ran it"})
    item.update(state="held", reason=reason, held=stamp())
    item.pop("worker", None)
    return shown(state, item)


def task(item: dict) -> str:
    """The Task its worker starts with: the piece's text word for word, then every note added to the item, each with its
    time and who added it, so nothing said about the piece after it was routed is lost."""
    if not item.get("notes"):
        return item["text"]
    notes = "\n".join(f"- {n['at']} ({n['by']}): {n['text']}" for n in item["notes"])
    return f"{item['text']}\n\nNotes on this piece, oldest first:\n{notes}"


def freeze(state: dict) -> dict | None:
    """Sean's freeze on new features, while it holds: when, by whom, and why."""
    return state.get("work_freeze")


def startable(state: dict, caller: dict | None, item: dict) -> None:
    may(caller, item)
    if item["state"] != "queued":
        raise Refused(f"{item['id']} is {item['state']}; only a queued item starts" + (": clear its Hold first" if item["state"] == "held" else ""))
    if item["priority"] == FROZEN and (frozen := freeze(state)):
        raise Refused(f"{item['id']} is {FROZEN} priority, and new features are frozen since {frozen['at']} by {frozen['by']}: "
                      f"{frozen['why']}; only quality, bus, and web items start until Sean or the Overwatcher lifts the freeze")


@op("work.startable", writes=False)
def _startable(state, caller, id):
    """The item, if the caller may start it now; asked before its worker is spawned, so a refused start sets nothing up."""
    item = find(state, id)
    startable(state, caller, item)
    return shown(state, item)


@op("work.freeze")
def _freeze(state, caller, on=True, why=None):
    """Freeze new features (the other band), with why, or with on false lift the freeze; Sean or the Overwatcher only."""
    if caller and caller["role"] != "overwatch":
        raise Refused("only Sean or the Overwatcher freezes or lifts the freeze on new features")
    if not on:
        lifted = state.pop("work_freeze", None)
        return {"frozen": False, **({"lifted": lifted} if lifted else {})}
    if not (why or "").strip():
        raise Refused("a freeze names why")
    state["work_freeze"] = {"at": stamp(), "by": (caller or {}).get("id") or "sean", "why": why}
    return {"frozen": True, **state["work_freeze"]}


@op("work.frozen", writes=False)
def _frozen(state, caller):
    return freeze(state)


@op("work.running")
def _running(state, caller, id, worker):
    """The item's worker started with its text as its Task."""
    item = find(state, id)
    startable(state, caller, item)
    item.update(state="running", worker=worker, started=stamp())
    return shown(state, item)


@op("work.note")
def _note(state, caller, id, text, replaces=None):
    """Add a note, or with replaces (its number, 1 first) correct one, keeping what it said as was."""
    item = find(state, id)
    may(caller, item)
    by = (caller or {}).get("id") or "system"
    if replaces is None:
        item["notes"].append({"at": stamp(), "by": by, "text": text})
        return shown(state, item)
    if not 1 <= replaces <= len(item["notes"]):
        raise Refused(f"{id} has no note {replaces}: it has {len(item['notes'])}")
    note = item["notes"][replaces - 1]
    note.update(was=note["text"], text=text, fixed=stamp(), fixed_by=by)
    return shown(state, item)


@op("work.landed")
def _landed(state, caller, worker, commits=None):
    """A worker's branch landed: the item it was running is landed."""
    if caller and caller["role"] != "overwatch":
        raise Refused("only a Landing marks work landed")
    done = [i for i in items(state) if i["state"] == "running" and i.get("worker") == worker]
    for item in done:
        item.update(state="landed", landed=stamp(), **({"commits": commits} if commits else {}))
    return {"landed": [i["id"] for i in done]}


@op("work.close")
def _close(state, caller, id, note):
    """Close an open item that ends without a land, with why; its worker, if it had one, stays on the item."""
    item = find(state, id)
    may(caller, item)
    if item["state"] not in OPEN:
        raise Refused(f"{id} is {item['state']}")
    if not (note or "").strip():
        raise Refused("closing a work item names why")
    item.update(state="closed", closed=stamp(), why=note)
    item.pop("reason", None)
    item["notes"].append({"at": item["closed"], "by": (caller or {}).get("id") or "system", "text": f"closed: {note}"})
    return shown(state, item)


@op("work.of", writes=False)
def _of(state, caller, worker):
    """The items a worker is running, asked before it is retired without a land."""
    return [shown(state, i) for i in items(state) if i["state"] == "running" and i.get("worker") == worker]
