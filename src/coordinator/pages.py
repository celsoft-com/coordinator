"""Pages by their Effort token: the one rule for which tokens name a page, and the one way a page made by mistake goes.

A token is an Effort's slug, `maintenance:<slug>` for a Maintenance Effort, `harness:` or `architect:` for a permanent
page, or empty for the Overwatcher's. Every op and tool that acts on a page refuses a token naming none (`require`),
since on 2026-11-01 a `decide` naming a Maintenance Effort that did not exist made one (FAILURES.md); only `coord new`
(`Effort.create`) and `plan route --to maintainer` (`Effort.open_maintenance`) make a page. `page.remove` takes away an
Effort or Maintenance Effort page made by mistake, only while nothing rests on it.
"""
from coordinator.bus import Refused, op
from coordinator.lifecycle import LIVE

MAINTENANCE_PREFIX = "maintenance:"
# Pages that always exist: the Overwatcher's and the two permanent pages, made on first use and never removed.
PERMANENT = ("", "overwatch", "harness:", "architect:")


def find(state: dict, token: str) -> dict | None:
    """The bus record of the page an Effort token names, or None (a Plan's token names no page)."""
    if not token or token.startswith("plan:"):
        return None
    if token in ("harness:", "architect:"):
        return state.get(token[:-1])
    if token.startswith(MAINTENANCE_PREFIX):
        return state.get("maintenance", {}).get(token[len(MAINTENANCE_PREFIX):])
    return state.get("efforts", {}).get(token)


def unknown(state: dict, token: str) -> str:
    if token.startswith(MAINTENANCE_PREFIX):
        kind, known = "Maintenance Effort", [MAINTENANCE_PREFIX + s for s in sorted(state.get("maintenance", {}))]
    else:
        kind, known = "Effort", sorted(state.get("efforts", {}))
    return (f"no {kind} {token!r}: the {kind}s are {', '.join(known) or 'none'} (the Maintainer names a Maintenance Effort by its slug "
            "alone), and harness: and architect: are the permanent pages; only `coord new` and `plan route --to maintainer` make a page")


def require(state: dict, token: str) -> None:
    """Refuse a token that names no existing page, naming the real ones."""
    if token not in PERMANENT and find(state, token) is None:
        raise Refused(unknown(state, token))


@op("page.known", writes=False)
def _known(state, caller, token):
    require(state, token)
    return {"token": token}


def blockers(state: dict, token: str, page: dict) -> list[str]:
    found = []
    if page.get("roster"):
        found.append(f"its Roster holds {', '.join(sorted(page['roster']))}")
    if page.get("pending"):
        found.append(f"Decisions {', '.join(sorted(page['pending']))} are open")
    if running := sorted(a["id"] for a in state.get("agents", {}).values() if a.get("effort") == token and a.get("lifecycle") in LIVE):
        found.append(f"{', '.join(running)} still run on it")
    if work := [i["id"] for i in state.get("work", []) if i.get("effort") == token and i.get("state") in ("queued", "held", "running")]:
        found.append(f"Work Queue items {', '.join(work)} are open on it")
    return found


@op("page.remove")
def _remove(state, caller, token, why):
    """Take away an Effort or Maintenance Effort page made by mistake, only with no Roster, no open Decision, no running
    agent, and no open Work Queue item on it; returns its state, which the caller keeps. Who may is the repair tool's check."""
    if not (why or "").strip():
        raise Refused("name why the page was made by mistake")
    if token in PERMANENT or token.startswith("plan:"):
        raise Refused(f"{token or 'overwatch'!r} is a permanent page, never removed")
    require(state, token)
    page = find(state, token)
    if found := blockers(state, token, page):
        raise Refused(f"{token} is in use, so it was not made by mistake: {'; '.join(found)}")
    if token.startswith(MAINTENANCE_PREFIX):
        state["maintenance"].pop(token[len(MAINTENANCE_PREFIX):])
    else:
        state["efforts"].pop(token)
    return {"token": token, "state": page}
