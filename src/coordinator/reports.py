"""Status Reports on the bus: a page never shows done or abandoned while a Decision on it is open.

Sean: "I have a lot of items in the web page marked Complete but that still have questions open. That's a system design
flaw that needs to be impossible." The `report.add` op is the one way a Status Report is recorded, and it checks the
page's open Decisions under the bus lock, so no caller and no Decision posted mid-way can get around it.
"""
from coordinator.bus import Refused, node, op

FINAL_STATES = ("done", "abandoned")


def open_decisions(pending: dict) -> list[dict]:
    """Every Decision still open on a page, answered or not: only resolve or force-close settles one."""
    return [{"id": pid, "question": " ".join(str(item.get("about") or item.get("request") or item.get("context") or "").split())[:120]}
            for pid, item in (pending or {}).items()]


def refusal(state: str, pending: dict) -> str | None:
    """Why a report in this state would be refused, naming each open Decision and how to settle it; None when it may be recorded."""
    found = open_decisions(pending) if state in FINAL_STATES else []
    if not found:
        return None
    listed = "; ".join(f"{d['id']}: {d['question']}" for d in found)
    return (f"a {state} report is refused while a Decision is open on this page ({listed}). Settle each first with resolve "
            f"(its id and Sean's answer), or have the Overwatcher force-close it with a reason, then report {state}.")


@op("report.add")
def _add(state, caller, key, entry):
    page = node(state, key) or {}
    if why := refusal(entry.get("state"), page.get("pending")):
        raise Refused(why)
    page = node(state, key, create=True)
    page.setdefault("reports", []).append(entry)
    return entry


def pages(state: dict) -> list[tuple[str, dict]]:
    """Every page on the bus by its Effort token."""
    found = [(slug, e) for slug, e in state.get("efforts", {}).items()]
    found += [(f"maintenance:{slug}", e) for slug, e in state.get("maintenance", {}).items()]
    found += [(f"{name}:", state[name]) for name in ("harness", "architect") if name in state]
    found += [("overwatch", state["overwatch"])] if "overwatch" in state else []
    return found


@op("report.final_open", writes=False)
def _final_open(state, caller):
    """Every page whose latest Status Report is done or abandoned while a Decision on it is open."""
    rows = []
    for token, page in pages(state):
        latest = (page.get("reports") or [{}])[-1]
        if latest.get("state") in FINAL_STATES and (found := open_decisions(page.get("pending"))):
            rows.append({"effort": token, "state": latest["state"], "reported": latest.get("at"), "open": found})
    return rows
