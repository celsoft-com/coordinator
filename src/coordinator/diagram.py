"""Diagram debt: a landed bus change the Design Document's diagram does not show yet.

Landing publishes its changed files; when any is a bus file (routing.BUS_FILES, the one list), the bus records one debt
entry for that landing, naming the commits. The entry stays open, shown on the Architect page, until `architect save` clears
the debt its run covered (`covered`) or the Architect confirms a landing needs no diagram change. Open entries are Architect work waiting on the
bus: the Architect Queue takes them from `diagram_debt` as they are and starts a fresh Architect for them, so no message about
them ever reaches a meeting with Sean (DESIGN.md gap 14).
"""
from coordinator.bus import Refused, op

AGENT = "architect"
# Cleared entries kept for the record; open ones always stay.
KEPT = 50


def stamp() -> str:
    from coordinator.effort import now
    return now()


def owe(state: dict, files: list[str], commits: list[str]) -> dict | None:
    """Record the debt a landing leaves when it changed any bus file; None when it changed none."""
    from coordinator import routing
    if not (changed := routing.bus_files(files)):
        return None
    n = state["diagram_debt_ids"] = state.get("diagram_debt_ids", 0) + 1
    entry = {"id": f"d{n}", "at": stamp(), "commits": commits, "files": changed}
    debts = state.setdefault("diagram_debt", [])
    debts.append(entry)
    cleared = [d for d in debts if d.get("cleared")]
    for d in cleared[:-KEPT] if len(cleared) > KEPT else []:
        debts.remove(d)
    return entry


def landing(entry: dict) -> str:
    """The landing a debt names, as the Architect page shows it."""
    return "; ".join(entry["commits"]) or ", ".join(entry["files"])


@op("diagram.debt", writes=False)
def _debt(state, caller):
    """Every open diagram debt, oldest first."""
    return [d for d in state.get("diagram_debt", []) if not d.get("cleared")]


def run_began(state: dict) -> str | None:
    """When the Architect whose edits a save commits began: its running queue item's start, else (a meeting) its latest
    start in its Lifecycle; None when no Architect ever started."""
    from coordinator import architect_queue
    if (item := architect_queue.running(state)) and item.get("started"):
        return item["started"]
    history = state.get("agents", {}).get(AGENT, {}).get("history", [])
    return next((h["at"] for h in reversed(history) if h["state"] in ("setting-up", "starting")), None)


def covered(state: dict) -> list[dict]:
    """The open debt a save covers: a debt run's own debt, else debt recorded before the Architect's run began. Debt landed
    mid-run was never in front of it, so it stays open for a run of its own."""
    from coordinator import architect_queue
    open_ = [d for d in state.get("diagram_debt", []) if not d.get("cleared")]
    if (item := architect_queue.running(state)) and item["kind"] == "debt":
        return [d for d in open_ if d["id"] in item["debts"]]
    began = run_began(state)
    return [d for d in open_ if began and d["at"] <= began]


@op("diagram.clear")
def _clear(state, caller, note, id=None):
    """Clear one open debt by id, or with none the debt the running Architect's save covers (`covered`)."""
    if caller and caller["role"] not in ("architect", "overwatch"):
        raise Refused("only the Architect or the Overwatcher clears diagram debt")
    open_ = covered(state) if id is None else [d for d in state.get("diagram_debt", []) if not d.get("cleared") and d["id"] == id]
    if id is not None and not open_:
        raise Refused(f"no open diagram debt {id}")
    at, by = stamp(), (caller or {}).get("id") or "system"
    for d in open_:
        d.update(cleared=at, by=by, note=note)
    return {"cleared": [d["id"] for d in open_]}
