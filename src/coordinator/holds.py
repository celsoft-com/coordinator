"""Sean's pause and stop as bus states: what they hold, nothing held is woken or routed to.

Sean pauses the whole system (`system.paused`), or one Effort (`paused` in its settings), or stops an Effort
(`stopped` in its settings, set by `coord stop`). An agent is held while the system is paused (all but the
Overwatcher, who is Sean's), while its Effort is paused or stopped, or while its own Lifecycle is stopped.
Held agents get no Wake-Up, no routed change or message (a send to one is refused, saying why), no liveness
flag, no Failure reminder, and no Rotation; what waits in their Inbox is delivered once they are released.
"""
from coordinator.bus import Refused, op


def stamp() -> str:
    from coordinator.effort import now
    return now()


def page(state: dict, token: str) -> dict | None:
    """The bus record of the page an Effort token names (an Effort, maintenance:<slug>, harness:, or architect:), or None."""
    if not token or token.startswith("plan:"):
        return None
    if token in ("harness:", "architect:"):
        return state.get(token[:-1])
    if token.startswith("maintenance:"):
        return state.get("maintenance", {}).get(token.split(":", 1)[1])
    return state.get("efforts", {}).get(token)


def effort_settings(state: dict, token: str) -> dict:
    return (page(state, token) or {}).get("settings", {})


def held(state: dict, agent: dict) -> str | None:
    """Why an agent is held by Sean's pause or stop, or None."""
    if agent.get("lifecycle") == "stopped":
        return f"{agent['id']} is stopped"
    if agent["role"] != "overwatch" and state.get("system", {}).get("paused"):
        return "Sean has paused the whole system"
    settings = effort_settings(state, agent.get("effort", ""))
    if settings.get("stopped"):
        return f"Sean stopped Effort {agent['effort']}"
    if settings.get("paused"):
        return f"Sean paused Effort {agent['effort']}"
    return None


def unreachable(state: dict, agent: dict) -> str | None:
    """Why the bus leaves an agent alone (no Wake-Up, liveness flag, Failure reminder, Dialog read, or Rotation), or None:
    held by Sean, or stopped by the account's Claude usage limit (usage.py). Messages still reach it; only held refuses them."""
    if why := held(state, agent):
        return why
    if limit := agent.get("usage_limit"):
        return f"{agent['id']} is stopped by the Claude {limit['limit']} limit" + (f" until {limit['resets']}" if limit.get("resets") else "")
    return None


@op("pause")
def _pause(state, caller, effort=None, on=True):
    """Pause (or, with on false, release) the whole system, or one Effort by its token."""
    if caller and caller["role"] not in ("overwatch", "coordinator"):
        raise Refused("only Sean, the Overwatcher, or a Coordinator for its own Effort pauses work")
    if caller and caller["role"] == "coordinator" and effort != caller["effort"]:
        raise Refused("a Coordinator pauses only its own Effort")
    if effort is None:
        state.setdefault("system", {})["paused"] = {"at": stamp(), "by": (caller or {}).get("id") or "sean"} if on else None
        return {"system": "paused" if on else "running"}
    record = page(state, effort)
    if record is None:
        raise Refused(f"no page {effort!r} to pause: name an Effort slug, maintenance:<slug>, harness:, or architect:")
    record.setdefault("settings", {})["paused"] = {"at": stamp(), "by": (caller or {}).get("id") or "sean"} if on else None
    return {"effort": effort, "paused": bool(on)}


@op("paused", writes=False)
def _paused(state, caller, effort=None):
    if effort is None:
        return state.get("system", {}).get("paused")
    return effort_settings(state, effort).get("paused")


@op("pause.show", writes=False)
def _show(state, caller):
    """Whether the whole system is paused, and every Effort Sean has paused or stopped, by its token."""
    found = {}
    tokens = [(slug, e) for slug, e in state.get("efforts", {}).items()]
    tokens += [(f"maintenance:{slug}", e) for slug, e in state.get("maintenance", {}).items()]
    tokens += [(f"{page}:", state[page]) for page in ("harness", "architect") if page in state]
    for token, effort in tokens:
        settings = effort.get("settings", {})
        if settings.get("paused") or settings.get("stopped"):
            found[token] = {k: settings[k] for k in ("paused", "stopped") if settings.get(k)}
    return {"system": state.get("system", {}).get("paused"), "efforts": found}
