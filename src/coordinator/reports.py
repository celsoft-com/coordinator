"""Status Reports and Decisions on the bus: no page is done while a Decision on it is open.

Sean: "I have a lot of items in the web page marked Complete but that still have questions open. That's a system design
flaw that needs to be impossible." Both orders are guarded under the bus lock (DESIGN.md, Status Reports and
Decisions): `report.add`, the one way a Status Report is recorded, refuses a done report while a Decision is open and
closes every open Decision with an abandoned one; `decision.add`, the one way a Decision is posted, refuses a page whose
latest report is done or abandoned until a working report reopens it.
"""
from coordinator.bus import Refused, node, op

FINAL_STATES = ("done", "abandoned")


def open_decisions(pending: dict) -> list[dict]:
    """Every Decision still open on a page, answered or not: only resolve, force-close, or an abandon settles one."""
    return [{"id": pid, "question": " ".join(str(item.get("about") or item.get("request") or item.get("context") or "").split())[:120]}
            for pid, item in (pending or {}).items()]


def listed(found: list[dict]) -> str:
    return "; ".join(f"{d['id']}: {d['question']}" for d in found)


def refusal(state: str, pending: dict) -> str | None:
    """Why a report in this state would be refused, naming each open Decision and how to settle it; None when it may be recorded."""
    found = open_decisions(pending) if state == "done" else []
    if not found:
        return None
    return (f"a done report is refused while a Decision is open on this page ({listed(found)}). Settle each first with resolve "
            f"(its id and Sean's answer), or have the Overwatcher force-close it with a reason, then report done.")


def final(page: dict) -> str | None:
    """The page's latest report state when it is done or abandoned."""
    state = ((page or {}).get("reports") or [{}])[-1].get("state")
    return state if state in FINAL_STATES else None


def contradiction(page: dict) -> dict | None:
    """A page whose latest report is done or abandoned while a Decision on it is open, from before the rule; None when consistent."""
    latest = ((page or {}).get("reports") or [{}])[-1]
    if final(page) and (found := open_decisions(page.get("pending"))):
        return {"state": latest["state"], "reported": latest.get("at"), "open": found,
                "fix": f"settle {', '.join(d['id'] for d in found)} with resolve or force-close, or record a working report if work goes on"}
    return None


@op("report.add")
def _add(state, caller, key, entry):
    page = node(state, key) or {}
    if why := refusal(entry.get("state"), page.get("pending")):
        raise Refused(why)
    page = node(state, key, create=True)
    if entry.get("state") == "abandoned" and page.get("pending"):
        # Abandoning closes its Decisions in the same op, each recorded with the reason, so none is dropped silently.
        closed = []
        for pid, item in list(page["pending"].items()):
            outcome = f"Closed by the abandoned report: {entry.get('summary', '')}"
            page.setdefault("resolved", []).append({"id": pid, **item, "resolved": entry["at"], "outcome": outcome})
            page.setdefault("journal", []).append({"at": entry["at"], "event": "abandon-closed", "id": pid, "about": item.get("about"), "reason": entry.get("summary", "")})
            closed.append(pid)
        page["pending"] = {}
        entry = {**entry, "closed": closed}
    page.setdefault("reports", []).append(entry)
    return entry


@op("decision.add")
def _decide(state, caller, key, item):
    page = node(state, key)
    if page is None:
        raise Refused(f"no page at {'/'.join(key)}")
    if done := final(page):
        raise Refused(f"a new Decision is refused on this page while its latest report is {done}: record a working report first, then ask.")
    page["ids"] = page.get("ids", 0) + 1
    pid = f"q{page['ids']}"
    page.setdefault("pending", {})[pid] = item
    return pid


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
    return [{"effort": token, **found} for token, page in pages(state) if (found := contradiction(page))]
