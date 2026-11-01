"""Diagram debt: a landed bus change the Design Document's diagram does not show yet.

Landing publishes its changed files; when any is a bus file (routing.BUS_FILES, the one list), the bus records one debt
entry for that landing and tells the Architect, naming the commits. The entry stays open, shown on the Architect page, until
`architect save` clears every open one or the Architect confirms a landing needs no diagram change. Open entries are
Architect work waiting on the bus, so the queue of Architect work can take them from `diagram_debt` as they are.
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


def notice(entry: dict) -> str:
    return (f"Bus change landed ({entry['id']}): {landing(entry)}. DESIGN.md and its diagram are behind until they show it as built: "
            f"update them and run architect save, or, if this landing needs no diagram change, confirm that with "
            f"mcp__bus__diagram_clear (id {entry['id']}, a note saying why).")


def landing(entry: dict) -> str:
    """The landing a debt names, as the Architect page shows it."""
    return "; ".join(entry["commits"]) or ", ".join(entry["files"])


@op("diagram.debt", writes=False)
def _debt(state, caller):
    """Every open diagram debt, oldest first."""
    return [d for d in state.get("diagram_debt", []) if not d.get("cleared")]


@op("diagram.clear")
def _clear(state, caller, note, id=None):
    """Clear one open debt by id, or every open one (a save brings DESIGN.md up to date with all of them)."""
    if caller and caller["role"] not in ("architect", "overwatch"):
        raise Refused("only the Architect or the Overwatcher clears diagram debt")
    open_ = [d for d in state.get("diagram_debt", []) if not d.get("cleared") and (id is None or d["id"] == id)]
    if id is not None and not open_:
        raise Refused(f"no open diagram debt {id}")
    at, by = stamp(), (caller or {}).get("id") or "system"
    for d in open_:
        d.update(cleared=at, by=by, note=note)
    return {"cleared": [d["id"] for d in open_]}
