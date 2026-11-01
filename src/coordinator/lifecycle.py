"""The bus's own lifecycle for every agent, kept apart from Herdr's pane state, and its one-agent slots.

Herdr says what a pane looks like right now; the lifecycle says what the system has done with the agent: set up, started,
running, stopped, retired. Only the moves in MOVES are allowed, and every move is kept in the agent's history.
"""
from coordinator.bus import Refused, op

LIVE = ("setting-up", "starting", "running", "stopping")
ENDED = ("stopped", "exited", "failed", "released", "retired", "throttled")
MOVES = {
    None: {"setting-up", "starting"},
    "setting-up": {"starting", "failed", "released", "retired"},
    "starting": {"running", "starting", "failed", "exited", "stopping", "released", "retired", "throttled"},
    "running": {"starting", "stopping", "exited", "reaped", "failed", "released", "retired", "throttled"},
    "stopping": {"stopped", "exited", "failed", "retired", "running", "throttled"},
    "throttled": {"starting", "running", "retired", "setting-up"},
    "stopped": {"starting", "running", "retired", "setting-up"},
    "exited": {"starting", "retired", "setting-up", "running"},
    "reaped": {"starting", "running", "exited", "retired"},
    "failed": {"setting-up", "starting", "retired", "running"},
    "released": {"setting-up", "starting", "running", "retired"},
    "retired": {"setting-up", "starting", "running"},
}
HISTORY_KEPT = 50
# How many agents each slot may hold at once (Sean's orders): a slot not named here holds one.
CAPACITY = {"maintenance": 2}


def stamp() -> str:
    from coordinator.effort import now
    return now()


def move(agent: dict, state: str, why: str = "") -> bool:
    """Move an agent to a lifecycle state; False when it is already there."""
    current = agent.get("lifecycle")
    if current == state and state != "starting":
        return False
    if state not in MOVES.get(current, set()):
        raise Refused(f"{agent['id']} is {current or 'new'}; it cannot go to {state}")
    agent["lifecycle"] = state
    agent["lifecycle_at"] = stamp()
    agent["history"] = [*agent.get("history", []), {"at": agent["lifecycle_at"], "state": state, **({"why": why} if why else {})}][-HISTORY_KEPT:]
    return True


def holding(state: dict, slot: str) -> list[str]:
    # A slot is held by its agents still in their lifecycle; one that ended frees its place by itself.
    agents = state.get("agents", {})
    return [i for i in state.get("slots", {}).get(slot, []) if agents.get(i, {}).get("lifecycle") not in ENDED]


@op("agent.request")
def _request(state, caller, id, role, effort="", slot=None, **where):
    """Register an agent the bus is about to set up, taking its slot first so two can never be set up at once."""
    agents = state.setdefault("agents", {})
    agent = agents.get(id)
    if agent and (agent["role"], agent.get("effort", "")) != (role, effort):
        raise Refused(f"agent ID {id} is the {agent['role']} of {agent.get('effort') or 'the system'}; an ID never changes role or Effort")
    if agent and agent.get("lifecycle") in LIVE:
        raise Refused(f"{id} is already {agent['lifecycle']}")
    if slot:
        held = holding(state, slot)
        if id not in held and len(held) >= CAPACITY.get(slot, 1):
            raise Refused(f"the {slot} slot is full ({', '.join(held)}); land, retire, or release one first")
    if not agent:
        agent = agents[id] = {"id": id, "role": role, "effort": effort, "created": stamp(), "sessions": [], "tokens": []}
    from coordinator.registry import FIELDS
    agent.update({k: v for k, v in where.items() if k in FIELDS and v is not None})
    move(agent, "setting-up")
    if slot:
        held = holding(state, slot)
        state.setdefault("slots", {})[slot] = [*held, *([] if id in held else [id])]
        agent["slot"] = slot
    return {"id": id, "lifecycle": agent["lifecycle"]}


@op("agent.state")
def _state(state, caller, id, to, why=""):
    agent = state.get("agents", {}).get(id)
    if not agent:
        raise Refused(f"no agent {id} on the bus")
    moved = move(agent, to, why)
    return {"id": id, "lifecycle": agent["lifecycle"], "moved": moved}


@op("slot.show", writes=False)
def _slot_show(state, caller, slot):
    return {"slot": slot, "holding": holding(state, slot), "capacity": CAPACITY.get(slot, 1)}
