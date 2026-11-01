"""Usage limits: a Session the account's Claude usage limit has stopped is held by the bus until it is back at work.

On 2026-11-01 the account's 5-hour limit froze every Session for 38 minutes; the waker kept typing Wake-Ups into them and
raised 55 Failures for that one cause. Now the waker loop reads each live agent's screen at most every RECHECK_SECONDS:
the limit at the bottom of it (screen.usage_limit) holds the agent (`usage_limit` on its record, read by
holds.unreachable), raising one usage-limit Failure naming the reset time and dropping its pending Wake-Up; while held it
gets no Wake-Up, no missed-wake or silent Failure, no reminder, and no Rotation. Once the screen no longer shows the limit
the hold clears, its Failure closes itself, and the clearing counts as a sign of life, so liveness starts its count afresh.
"""
import time

from coordinator.bus import op

RECHECK_SECONDS = 30


def stamp() -> str:
    from coordinator.effort import now
    return now()


@op("usage.plan", writes=False)
def _plan(state, caller):
    """Every agent whose screen may show a usage limit, with the limit the bus holds it for (None when not held)."""
    from coordinator.wake import WAKEABLE
    return [{"agent": a["id"], "pane": a["pane"], "held": a.get("usage_limit")} for a in state.get("agents", {}).values()
            if a.get("lifecycle") in WAKEABLE and a.get("pane") and a.get("kind", "claude") == "claude"]


@op("usage.seen")
def _seen(state, caller, agent, limit=None):
    """What the agent's screen shows now: a new limit holds it with one Failure; a cleared one releases it and closes that."""
    from coordinator import failures, liveness, wake
    record = state.get("agents", {}).get(agent)
    held = (record or {}).get("usage_limit")
    if not record or (not limit and not held):
        return {"changed": None}
    if limit and held:
        held.update(limit)
        return {"changed": None}
    if limit:
        resets = f", which resets {limit['resets']}" if limit.get("resets") else ""
        failure = failures.raise_failure(state, agent, "usage-limit",
                                         f"{agent} is stopped by the Claude {limit['limit']} limit{resets}; the bus sends it no Wake-Up and raises "
                                         "no missed-wake or silent Failure until it is back at work, then closes this Failure itself")
        record["usage_limit"] = {"at": stamp(), **limit, "failure": failure["id"]}
        # A Wake-Up typed into the frozen Session would only be missed; its messages stay unread and wake it once released.
        wake.forget(state, agent)
        return {"changed": "held", "failure": failure["id"]}
    record.pop("usage_limit")
    liveness.seen(record)
    failure = state.get("failures", {}).get(held.get("failure"))
    if failure and failure["open"]:
        failures.close(state, failure, "back at work: its screen no longer shows the usage limit", "bus")
    return {"changed": "released", "failure": held.get("failure")}


_checked: dict[str, float] = {}


def step(now: float | None = None) -> dict:
    """One pass: read each live agent's screen (at most every RECHECK_SECONDS) and tell the bus only what changed."""
    from coordinator import bus, herdr, screen
    now = now or time.time()
    changed = {}
    for a in bus.call("usage.plan"):
        if now - _checked.get(a["agent"], 0) < RECHECK_SECONDS:
            continue
        _checked[a["agent"]] = now
        try:
            limit = screen.usage_limit(herdr.visible(a["pane"]))
        except herdr.HerdrError:
            continue
        if bool(limit) != bool(a["held"]) and (result := bus.call("usage.seen", agent=a["agent"], limit=limit))["changed"]:
            changed[a["agent"]] = result["changed"]
    return changed
