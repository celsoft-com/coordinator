"""Failures and expected replies: whatever the bus catches going wrong goes to the right agent and stays open until acted on.

A Failure about an agent goes to its lead (the Overwatcher when it has none); an overdue reply goes to the agent that is
waiting for it. Each is kept open on the bus, shown on its Effort's page, and repeated to its agent every REMIND_SECONDS
until that agent (or the Overwatcher) closes it with what it did.
"""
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


def raise_failure(state: dict, agent_id: str, kind: str, text: str, to: str | None = None) -> dict:
    from coordinator import routing
    n = state["failure_ids"] = state.get("failure_ids", 0) + 1
    agents = state.get("agents", {})
    to = to or agents.get(agent_id, {}).get("lead") or "overwatch"
    failure = {"id": f"f{n}", "at": stamp(), "agent": agent_id, "effort": agents.get(agent_id, {}).get("effort", ""), "kind": kind,
               "text": text, "to": to, "open": True, "told": stamp()}
    state.setdefault("failures", {})[failure["id"]] = failure
    if to in agents:
        routing.deliver(state, to, {"from": "bus", "type": "failure", "text": f"{failure['id']}: {text}", "agent": agent_id})
    return failure


@op("failure.raise")
def _raise(state, caller, agent, kind, text, to=None):
    return raise_failure(state, agent, kind, text, to)


@op("failures", writes=False)
def _failures(state, caller, open_only=True, effort=None):
    found = [f for f in state.get("failures", {}).values() if f["open"] or not open_only]
    return [f for f in found if effort is None or f.get("effort") == effort]


@op("failure.close")
def _close(state, caller, id, note):
    failure = state.get("failures", {}).get(id)
    if not failure:
        raise Refused(f"no Failure {id}")
    if not failure["open"]:
        raise Refused(f"{id} is already closed")
    if caller and caller["id"] != failure["to"] and caller["role"] != "overwatch":
        raise Refused(f"{id} is {failure['to']}'s to act on")
    failure.update(open=False, closed=stamp(), note=note, by=(caller or {}).get("id") or "system")
    return failure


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
              and not (f["to"] in agents and holds.held(state, agents[f["to"]]))]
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
