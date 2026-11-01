"""Failures and expected replies: whatever the bus catches going wrong goes to the right agent and stays open until acted on.

A Failure about an agent goes to its lead (the Overwatcher when it has none); an overdue reply goes to the agent that is
waiting for it. Each is kept open on the bus, shown on its Effort's page, and repeated to its agent every REMIND_SECONDS
until that agent (or the Overwatcher) closes it with what it did. The same kind of Failure about the same agent, to the same
agent, raised again while one is open is that one again: it counts the repeat and keeps the newest text, so one cause
(a usage limit freezing every Session, 2026-11-01) never fills the bus with Failures. Many close in one call by ids, id
ranges, or agent and kind.
"""
import re
from datetime import datetime

from coordinator.bus import Refused, op

REMIND_SECONDS = 900
# How long an agent may take to answer a message that expects a reply, unless the sender says otherwise.
REPLY_SECONDS = 1800


def stamp() -> str:
    from coordinator.effort import now
    return now()


def age(at: str, now: float) -> float:
    return now - datetime.fromisoformat(at).timestamp()


def raise_failure(state: dict, agent_id: str, kind: str, text: str, to: str | None = None, **fields) -> dict:
    """Raise a Failure, or count a repeat of the open one of the same kind about the same agent to the same agent; fields
    (a missed Wake-Up's wake id, say) are kept on it, the newest winning."""
    from coordinator import routing
    agents = state.get("agents", {})
    to = to or agents.get(agent_id, {}).get("lead") or "overwatch"
    repeat = next((f for f in state.get("failures", {}).values() if f["open"] and (f["agent"], f["kind"], f["to"]) == (agent_id, kind, to)), None)
    if repeat:
        repeat["count"] = repeat.get("count", 1) + 1
        repeat.update(fields, last=stamp(), text=f"{text} (repeated: {repeat['count']} times since {repeat['at']})")
        return repeat
    n = state["failure_ids"] = state.get("failure_ids", 0) + 1
    failure = {"id": f"f{n}", "at": stamp(), "agent": agent_id, "effort": agents.get(agent_id, {}).get("effort", ""), "kind": kind,
               "text": text, "to": to, "open": True, "told": stamp(), **fields}
    state.setdefault("failures", {})[failure["id"]] = failure
    if to in agents:
        routing.deliver(state, to, {"from": "bus", "type": "failure", "text": f"{failure['id']}: {text}", "agent": agent_id})
    return failure


def close(state: dict, failure: dict, note: str, by: str) -> dict:
    failure.update(open=False, closed=stamp(), note=note, by=by)
    return failure


@op("failure.raise")
def _raise(state, caller, agent, kind, text, to=None):
    return raise_failure(state, agent, kind, text, to)


@op("failures", writes=False)
def _failures(state, caller, open_only=True, effort=None):
    found = [f for f in state.get("failures", {}).values() if f["open"] or not open_only]
    return [f for f in found if effort is None or f.get("effort") == effort]


def refusal(failure: dict | None, id: str, caller: dict | None) -> str | None:
    """Why this caller may not close this Failure, or None: the agent it was sent to, the Overwatcher, or the system may."""
    if not failure:
        return f"no Failure {id}"
    if not failure["open"]:
        return f"{id} is already closed"
    if caller and caller["id"] != failure["to"] and caller["role"] != "overwatch":
        return f"{id} is {failure['to']}'s to act on"
    return None


def number(id: str) -> int:
    if not re.fullmatch(r"f\d+", id):
        raise Refused(f"{id} is not a Failure id (f<N>, or a range f<N>-f<M>)")
    return int(id[1:])


def chosen(state: dict, ids: list[str] | None, agent: str | None, kind: str | None) -> list[str]:
    """The Failure ids a bulk close names: each id or range (f12-f66, every open one in it), else every open one about agent
    (and of kind, when given)."""
    found = state.get("failures", {})
    if ids:
        named = []
        for part in (p.strip() for i in ids for p in i.split(",") if p.strip()):
            if "-" in part:
                low, high = (number(x.strip()) for x in part.split("-", 1))
                named += [f["id"] for f in found.values() if low <= int(f["id"][1:]) <= high and f["open"]]
            else:
                named.append(part)
        return list(dict.fromkeys(named))
    if not agent and not kind:
        raise Refused("name the Failures to close: an id, ids or ranges, or an agent and kind")
    return [f["id"] for f in found.values() if f["open"] and (not agent or f["agent"] == agent) and (not kind or f["kind"] == kind)]


@op("failure.close")
def _close(state, caller, note, id=None, ids=None, agent=None, kind=None):
    """Close one Failure by id; or many by ids (ranges f12-f66 allowed), or by agent and kind, with one note. A bulk close
    closes each one this caller may and names each it may not; it is refused only when it closes none."""
    by = (caller or {}).get("id") or "system"
    if id and not (ids or agent or kind):
        failure = state.get("failures", {}).get(id)
        if why := refusal(failure, id, caller):
            raise Refused(why)
        return close(state, failure, note, by)
    targets = chosen(state, [id, *(ids or [])] if id else ids, agent, kind)
    closed, refused = [], {}
    for i in targets:
        failure = state.get("failures", {}).get(i)
        if why := refusal(failure, i, caller):
            refused[i] = why
        else:
            closed.append(close(state, failure, note, by)["id"])
    if not closed:
        raise Refused("closed none: " + ("; ".join(refused.values()) if refused else "no open Failure matches"))
    return {"closed": closed, "refused": refused}


def expect(state: dict, message: dict, seconds: float) -> None:
    """Record that a message's sender waits for a reply from its recipient."""
    state.setdefault("expected", {})[str(message["id"])] = {
        "id": message["id"], "from": message["from"], "to": message["to"], "at": message["at"], "seconds": seconds,
        "text": message["text"][:200], "open": True}


def answered(state: dict, message: dict) -> None:
    # Any message back from the recipient to the one waiting answers the oldest open expectation between them.
    for e in sorted(state.get("expected", {}).values(), key=lambda e: e["id"]):
        if e["open"] and e["from"] == message["to"] and e["to"] == message["from"]:
            e.update(open=False, answered=message["id"])
            return


@op("checks.plan", writes=False)
def _plan(state, caller, now):
    overdue = [e["id"] for e in state.get("expected", {}).values() if e["open"] and not e.get("overdue") and age(e["at"], now) >= e["seconds"]]
    from coordinator import holds
    agents = state.get("agents", {})
    remind = [f["id"] for f in state.get("failures", {}).values() if f["open"] and age(f.get("told") or f["at"], now) >= REMIND_SECONDS
              and not (f["to"] in agents and holds.unreachable(state, agents[f["to"]]))]
    return {"overdue": overdue, "remind": remind}


@op("checks.overdue")
def _overdue(state, caller, id):
    e = state.get("expected", {}).get(str(id))
    if not e or not e["open"] or e.get("overdue"):
        return {"raised": False}
    e["overdue"] = stamp()
    failure = raise_failure(state, e["to"], "overdue-reply", f"{e['to']} has not replied to {e['from']}'s message {e['id']} (\"{e['text'][:80]}\")", to=e["from"])
    return {"raised": True, "failure": failure["id"]}


@op("checks.remind")
def _remind(state, caller, id):
    from coordinator import routing
    f = state.get("failures", {}).get(id)
    if not f or not f["open"]:
        return {"reminded": False}
    f["told"] = stamp()
    if f["to"] in state.get("agents", {}):
        routing.deliver(state, f["to"], {"from": "bus", "type": "failure", "text": f"Still open: {f['id']}: {f['text']}. Act on it, then close it with what you did.", "agent": f["agent"]})
    return {"reminded": True}


def step(now: float) -> dict:
    from coordinator import bus
    plan = bus.call("checks.plan", now=now)
    raised = [i for i in plan["overdue"] if bus.call("checks.overdue", id=i)["raised"]]
    reminded = [i for i in plan["remind"] if bus.call("checks.remind", id=i)["reminded"]]
    return {"overdue": raised, "reminded": reminded}
