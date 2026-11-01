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
# Roles the Reaper never moves to reaped: long-lived leads, and the Architect and Harness Agent, which wait on Sean.
NEVER_REAPED = frozenset({"overwatch", "coordinator", "maintainer", "architect", "harness"})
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


def reapable(agent: dict) -> bool:
    """Whether the Reaper may end this agent's Session once it idles: running, a Claude Session, and of a role it may reap."""
    return agent.get("lifecycle") == "running" and agent.get("kind", "claude") == "claude" and agent.get("role") not in NEVER_REAPED


def occupies(agent: dict, running: list[str]) -> bool:
    if agent.get("lifecycle") not in ENDED:
        return True
    # Release leaves the pane untouched, so a released (or exited, stopped) agent whose Claude still runs there, by Herdr's
    # word (running, the panes the caller found an agent in), keeps its place: that is how a third and fourth Maintenance
    # Agent got started.
    return agent.get("lifecycle") != "retired" and agent.get("pane") in running


def of_slot(agent: dict, slot: str) -> bool:
    # By its slot, or by the role the slot is named for, so agents started before slots count too.
    return (agent.get("slot") or agent.get("role")) == slot


def holding(state: dict, slot: str, running: list[str] | None = None) -> list[str]:
    """The agents holding a slot: every agent of it still in its lifecycle or still running in its pane."""
    return [i for i, a in state.get("agents", {}).items() if of_slot(a, slot) and occupies(a, running or [])]


@op("agent.request")
def _request(state, caller, id, role, effort="", slot=None, running=None, **where):
    """Register an agent the bus is about to set up, taking its slot first so two can never be set up at once."""
    agents = state.setdefault("agents", {})
    agent = agents.get(id)
    if agent and (agent["role"], agent.get("effort", "")) != (role, effort):
        raise Refused(f"agent ID {id} is the {agent['role']} of {agent.get('effort') or 'the system'}; an ID never changes role or Effort")
    if agent and agent.get("lifecycle") in LIVE:
        raise Refused(f"{id} is already {agent['lifecycle']}")
    if slot:
        held = holding(state, slot, running)
        if id not in held and len(held) >= CAPACITY.get(slot, 1):
            raise Refused(f"the {slot} slot is full ({', '.join(held)}); land, retire, or release one first")
        if id in held and agent.get("lifecycle") in ENDED:
            # Out of its Lifecycle yet holding the slot: its old Claude still runs in its pane, so a new one would be a second.
            # (One still in its Lifecycle is refused above; a relaunch in place, such as rotate, revive, or a restart, never
            # requests the agent again: it goes through agent.launch.)
            raise Refused(f"{id} still runs in its pane {agent.get('pane')}; end it first")
    if not agent:
        agent = agents[id] = {"id": id, "role": role, "effort": effort, "created": stamp(), "sessions": [], "tokens": []}
    from coordinator.registry import FIELDS
    agent.update({k: v for k, v in where.items() if k in FIELDS and v is not None})
    move(agent, "setting-up")
    if slot:
        agent["slot"] = slot
    return {"id": id, "lifecycle": agent["lifecycle"]}


@op("agent.state")
def _state(state, caller, id, to, why=""):
    agent = state.get("agents", {}).get(id)
    if not agent:
        raise Refused(f"no agent {id} on the bus")
    moved = move(agent, to, why)
    if moved:
        leave(state, id, to)
    return {"id": id, "lifecycle": agent["lifecycle"], "moved": moved}


def leave(state: dict, agent_id: str, to: str) -> None:
    """An agent the waker no longer wakes drops its pending wake-up; retired, it never comes back for the changes routed to it."""
    from coordinator import routing, wake
    if to in wake.WAKEABLE:
        return
    wake.forget(state, agent_id)
    if to == "retired":
        routing.drop(state, agent_id, "retired")


@op("slot.show", writes=False)
def _slot_show(state, caller, slot, running=None):
    return {"slot": slot, "holding": holding(state, slot, running), "capacity": CAPACITY.get(slot, 1)}


# How old the bus's mirror of Herdr may be for settle to trust that a pane has no agent.
MIRROR_SECONDS = 30


@op("agent.settle")
def _settle(state, caller, now, handed_off=()):
    """Agents whose Session ended as asked: one stopping, or a Planner whose Plan was handed off, with no agent left in its
    pane by the bus's mirror of Herdr, is stopped. An exit nobody asked for is never settled here."""
    view = state.get("herdr") or {}
    if not view.get("ok") or now - view.get("at", 0) > MIRROR_SECONDS:
        return []
    live = {a.get("pane_id") for a in view.get("agents", [])}
    settled = []
    for agent in state.get("agents", {}).values():
        if agent.get("pane") in live or not agent.get("pane"):
            continue
        if agent.get("lifecycle") == "stopping":
            move(agent, "stopped", "its Session ended as asked")
        elif agent.get("lifecycle") == "running" and agent["id"] in handed_off:
            # Never one still starting: Herdr shows no agent in a pane until its start comes up.
            move(agent, "stopping", "its Plan was handed off")
            move(agent, "stopped", "its Session ended after its Plan Handoff")
        else:
            continue
        leave(state, agent["id"], "stopped")
        settled.append(agent["id"])
    return settled


def step(now: float) -> list[str]:
    """One pass, beside the waker: settle every agent whose Session ended as asked."""
    from coordinator import bus, plans
    handed_off = []
    for slug in plans.all_slugs():
        try:
            if plans.read(slug).get("status") != "draft":
                handed_off.append(plans.name(slug))
        except (plans.PlanError, ValueError):
            continue
    return bus.call("agent.settle", now=now, handed_off=handed_off)
