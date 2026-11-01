"""Liveness: an agent the bus has in its Lifecycle that has gone silent past its limit is flagged, whatever Herdr says.

A sign of life is anything the agent does that reaches the bus: any call it makes (every tool call passes the Guard,
which asks the bus about its Session) or a change to its transcript, which the status loop sees. Herdr can show an agent
working while it is hung; silence past LIMITS while Herdr does not show it idle, blocked, or done is flagged on the
agent and raised to its lead as a Failure, once per silence. The flag clears at its next sign of life.
"""
from datetime import datetime

from coordinator import holds
from coordinator.bus import op

# Seconds of silence allowed per role while the agent should be working: a few minutes, since every tool call and
# transcript change is a sign of life (f4 came 34 minutes after its agent stopped, when the limit was 20).
DEFAULT_LIMIT = 300
LIMITS = {"overwatch": 900, "coordinator": 900, "planner": 900, "architect": 900, "maintainer": 600}
# Herdr states in which silence is expected: the agent is waiting at its prompt, on a Dialog, or between turns.
QUIET = ("idle", "done", "blocked")


def stamp() -> str:
    from coordinator.effort import now
    return now()


def seen(agent: dict) -> None:
    agent["seen"] = stamp()
    agent.pop("silent", None)


@op("agent.seen")
def _seen(state, caller, session=None, id=None):
    for agent in state.get("agents", {}).values():
        if agent["id"] == id or (session and agent.get("session") == session):
            seen(agent)
            return {"id": agent["id"]}
    return {"id": None}


def herdr_status(state: dict, pane: str | None) -> str | None:
    return next((a.get("agent_status") for a in state.get("herdr", {}).get("agents", []) if a["pane_id"] == pane), None)


@op("liveness.plan", writes=False)
def _plan(state, caller, now):
    silent = []
    for agent in state.get("agents", {}).values():
        # An agent on a Dialog is waiting, not silent: blocked.py has already told its lead.
        if agent.get("lifecycle") != "running" or agent.get("kind", "claude") != "claude" or agent.get("silent") or agent.get("dialog"):
            continue
        if herdr_status(state, agent.get("pane")) in QUIET or holds.unreachable(state, agent):
            continue
        since = agent.get("seen") or agent.get("lifecycle_at")
        quiet = now - datetime.fromisoformat(since).timestamp() if since else 0
        if quiet >= LIMITS.get(agent["role"], DEFAULT_LIMIT):
            silent.append({"id": agent["id"], "minutes": int(quiet // 60), "herdr": herdr_status(state, agent.get("pane"))})
    return silent


@op("liveness.flag")
def _flag(state, caller, id, minutes, herdr=None):
    agent = state.get("agents", {}).get(id)
    if not agent or agent.get("silent"):
        return {"flagged": False}
    agent["silent"] = stamp()
    from coordinator import failures
    shown = f"Herdr shows it {herdr}" if herdr else "Herdr shows no agent state for it"
    failures.raise_failure(state, id, "silent", f"{id} has been silent {minutes} minutes (no bus call or transcript change), while {shown}")
    return {"flagged": True}


def step(now: float) -> list[str]:
    from coordinator import bus
    return [s["id"] for s in bus.call("liveness.plan", now=now) if bus.call("liveness.flag", **s)["flagged"]]
