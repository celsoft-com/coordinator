"""Failures the bus raises: each goes to the agent's lead as a message and stays on the bus, open, until acted on."""
from coordinator.bus import op


def stamp() -> str:
    from coordinator.effort import now
    return now()


def raise_failure(state: dict, agent_id: str, kind: str, text: str) -> dict:
    from coordinator import routing
    n = state["failure_ids"] = state.get("failure_ids", 0) + 1
    agent = state.get("agents", {}).get(agent_id, {})
    lead = agent.get("lead") or "overwatch"
    failure = {"id": f"f{n}", "at": stamp(), "agent": agent_id, "kind": kind, "text": text, "to": lead, "open": True}
    state.setdefault("failures", {})[failure["id"]] = failure
    if lead in state.get("agents", {}):
        routing.deliver(state, lead, {"from": "bus", "type": "failure", "text": f"{failure['id']}: {text}", "agent": agent_id})
    return failure


@op("failures", writes=False)
def _failures(state, caller, open_only=True):
    return [f for f in state.get("failures", {}).values() if f["open"] or not open_only]
