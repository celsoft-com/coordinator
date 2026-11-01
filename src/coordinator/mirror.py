"""Herdr's view of every pane, kept on the bus so the Web Page shows only bus state.

The web server refreshes it every few seconds beside the waker; a reader that finds it older than MAX_AGE refreshes it
first. It holds Herdr's state exactly as Herdr reports it, nothing computed.
"""
import time

from coordinator import bus, herdr

MAX_AGE = 5


def refresh() -> dict:
    try:
        snap = herdr.snapshot()
        snap = {"agents": snap.get("agents", []), "workspaces": snap.get("workspaces", []), "tabs": snap.get("tabs", [])}
        spaces = herdr.space_names(snap)
        ok = True
    except herdr.HerdrError:
        snap, spaces, ok = {"agents": [], "workspaces": [], "tabs": []}, {}, False
    overwatch = (bus.call("agent.get", id="overwatch") or {}).get("pane")
    if not overwatch or not any(a["pane_id"] == overwatch for a in snap["agents"]):
        from coordinator import system
        overwatch = system.overwatch_pane(snap) if ok else None
    view = {"at": time.time(), "ok": ok, "agents": snap["agents"], "spaces": spaces, "overwatch_pane": overwatch}
    bus.write(["herdr"], view)
    return view


def view(max_age: float | None = None) -> dict:
    found = bus.read(["herdr"])
    if not found or time.time() - found.get("at", 0) > (MAX_AGE if max_age is None else max_age):
        found = refresh()
    return found
