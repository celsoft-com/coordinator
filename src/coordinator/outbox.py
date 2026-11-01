"""The Outbox: Session control held for an agent (a Plan Handoff's /exit, a /model switch) until it is at its prompt.

It is bus state, and the `outbox` server job is the one thing that types it, so nothing waits on whichever Watcher
happens to run, and nothing is typed twice: an entry leaves the bus before it is typed, and goes back only when Herdr
refused the typing. Each entry is for the Session its pane held when it was queued; once that Session has left the
pane the entry is dropped, never typed into whatever Session holds the pane next.
"""
import json

from coordinator import agents, architect_queue, bus, herdr
from coordinator.effort import ROOT, now

INTERVAL_SECONDS = 3
# Where the Outbox lived before the bus; the job moves what is left there onto the bus once, then keeps the file in tmp/bus/legacy.
LEGACY = ROOT / "tmp" / "outbox.json"
# Session control (/exit, /model, /remote-control) waits for the turn to finish rather than cutting into it.
TURN_ENDED = ("idle", "done")
DROPPED_KEPT = 50


def _session(agent: dict | None) -> str | None:
    return ((agent or {}).get("agent_session") or {}).get("value")


def _may_queue(state, caller, pane):
    # Typing into a pane is denied to every agent, so only the system, the Overwatcher, or the agent whose pane it is may queue.
    own = state.get("agents", {}).get((caller or {}).get("id"), {}).get("pane")
    if caller and caller["role"] != "overwatch" and own != pane:
        raise bus.Refused(f"{caller.get('id')} may not queue Session control for pane {pane}")


def _system_only(caller):
    if caller:
        raise bus.Refused("only the web server's outbox job takes from the Outbox")


def _append(state, pane, at, text, session):
    state["outbox_seq"] = state.get("outbox_seq", 0) + 1
    entry = {"id": state["outbox_seq"], "at": at, "text": text, "session": session}
    state.setdefault("outbox", {}).setdefault(pane, []).append(entry)
    return entry


@bus.op("outbox.add")
def _add(state, caller, pane, text):
    _may_queue(state, caller, pane)
    if why := architect_queue.opens(state, pane, text):
        raise bus.Refused(why)
    # The Session the bus's mirror of Herdr shows in the pane is the one this is for.
    held = next((a for a in (state.get("herdr") or {}).get("agents", []) if a.get("pane_id") == pane), None)
    return _append(state, pane, now(), text, _session(held))


@bus.op("outbox.take")
def _take(state, caller, pane, id, dropped=""):
    _system_only(caller)
    box = state.get("outbox", {})
    queue = box.get(pane, [])
    for i, entry in enumerate(queue):
        if entry["id"] == id:
            queue.pop(i)
            if not queue:
                del box[pane]
            if dropped:
                kept = state.setdefault("outbox_dropped", [])
                kept.append({**entry, "pane": pane, "dropped": now(), "why": dropped})
                del kept[:-DROPPED_KEPT]
            return entry
    return None


@bus.op("outbox.put_back")
def _put_back(state, caller, pane, entry):
    _system_only(caller)
    state.setdefault("outbox", {}).setdefault(pane, []).insert(0, entry)


@bus.op("outbox.import")
def _import(state, caller, box, sessions):
    _system_only(caller)
    added = 0
    for pane, entries in box.items():
        queue = state.get("outbox", {}).get(pane, [])
        for e in entries:
            # Nothing to type, no Session in the pane to type it to, or moved already by an earlier run.
            if not e.get("text") or not sessions.get(pane) or any(q["at"] == e["at"] and q["text"] == e["text"] for q in queue):
                continue
            _append(state, pane, e["at"], e["text"], sessions[pane])
            queue = state["outbox"][pane]
            added += 1
    return added


def queue(pane: str, text: str) -> dict:
    """Hold Session control for the Session now in a pane; the outbox job types it once that Session is at its prompt with no Dialog."""
    return bus.call("outbox.add", pane=pane, text=text)


def pending() -> dict[str, list[dict]]:
    """Every pane's held Session control, oldest first: id, at, text, and the Session it is for."""
    return bus.read(["outbox"]) or {}


def migrate(live: dict[str, dict]) -> int:
    """Move entries left in the old tmp/outbox.json onto the bus, once and idempotently, each for the Session now in its pane.

    An entry with no text, or whose pane holds no Session, is not moved. Returns how many were added.
    """
    if not LEGACY.exists():
        return 0
    box = json.loads(LEGACY.read_text() or "{}")
    added = bus.call("outbox.import", box=box, sessions={pane: _session(live.get(pane)) for pane in box})
    keep = bus.DIR / "legacy" / LEGACY.name
    keep.parent.mkdir(parents=True, exist_ok=True)
    LEGACY.replace(keep)
    LEGACY.with_suffix(".lock").unlink(missing_ok=True)
    return added


def _deliver(pane: str, entries: list[dict], agent: dict | None) -> list[str]:
    typed = []
    for entry in entries:
        if not agent or (entry.get("session") and entry["session"] != _session(agent)):
            bus.call("outbox.take", pane=pane, id=entry["id"], dropped="its Session left the pane" if agent else "no agent in its pane")
            continue
        # Typed text lands in whatever Dialog is open, so look at the screen right before every entry.
        if not agents.at_prompt(pane):
            break
        if entry["text"].startswith("/") and agents.status(pane) not in TURN_ENDED:
            break
        if not bus.call("outbox.take", pane=pane, id=entry["id"]):
            continue
        try:
            herdr.prompt(pane, entry["text"])
        except herdr.HerdrError:
            bus.call("outbox.put_back", pane=pane, entry=entry)
            raise
        typed.append(entry["text"])
    return typed


def step() -> dict[str, list[str]]:
    """One pass of the outbox job: type each pane's held Session control, in order, while its Session is at its prompt."""
    box = pending()
    if not box and not LEGACY.exists():
        return {}
    live = {a["pane_id"]: a for a in herdr.agents()}
    migrate(live)
    sent = {}
    for pane, entries in pending().items():
        try:
            if typed := _deliver(pane, entries, live.get(pane)):
                sent[pane] = typed
        except herdr.HerdrError:
            continue
    return sent
