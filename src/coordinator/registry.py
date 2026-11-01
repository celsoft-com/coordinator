"""Agent identity on the bus: who runs where, and which agent every call comes from.

An agent's ID, role, and Effort never change. Each launch gives it a fresh token; its Session claims the ID, and a new
Session may claim it later, but a Session once replaced may never claim it again, so two Sessions fighting over one ID
are caught: the replaced one is refused on every call.
"""
import hashlib
import secrets

from coordinator.bus import Refused, op
from coordinator.lifecycle import move

FIELDS = ("pane", "tab", "workspace", "cwd", "repo", "kind", "lead", "name", "worktree", "branch", "mcp")
TOKENS_KEPT = 4


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def stamp() -> str:
    from coordinator.effort import now
    return now()


def identify(state: dict, token: str | None, session: str | None) -> dict | None:
    """The agent a call comes from, or None for the system's own processes; a bad token or a replaced Session is refused."""
    agents = state.get("agents", {})
    if token:
        found = next((a for a in agents.values() if digest(token) in a.get("tokens", [])), None)
        if not found:
            raise Refused("this token belongs to no agent the bus launched")
    elif session:
        found = next((a for a in agents.values() if session in sessions_of(a)), None)
        if not found:
            return None
    else:
        return None
    if session and session in replaced(found):
        raise Refused(f"Session {session} was replaced as {found['id']} and may not act for it again; stop now")
    # Any call from the agent is a sign of life (liveness.py); a server keeps it in memory until its next save.
    from coordinator import liveness
    liveness.seen(found)
    return {"id": found["id"], "role": found["role"], "effort": found.get("effort", ""), **({"session": session} if session else {})}


def sessions_of(agent: dict) -> list[str]:
    return [s["id"] for s in agent.get("sessions", [])]


def replaced(agent: dict) -> set[str]:
    return {s["id"] for s in agent.get("sessions", []) if s.get("replaced")}


@op("agent.launch")
def _launch(state, caller, id, role, effort="", **where):
    """Register an agent the bus is starting, or start an existing one again, and give it a fresh token."""
    agents = state.setdefault("agents", {})
    agent = agents.get(id)
    if agent and (agent["role"], agent.get("effort", "")) != (role, effort):
        raise Refused(f"agent ID {id} is the {agent['role']} of {agent.get('effort') or 'the system'}; an ID never changes role or Effort")
    if not agent:
        agent = agents[id] = {"id": id, "role": role, "effort": effort, "created": stamp(), "sessions": [], "tokens": []}
    token = secrets.token_urlsafe(24)
    agent["tokens"] = [*agent.get("tokens", []), digest(token)][-TOKENS_KEPT:]
    agent.update({k: v for k, v in where.items() if k in FIELDS and v is not None}, launched=stamp())
    move(agent, "starting")
    return {"id": id, "token": token}


@op("agent.claim")
def _claim(state, caller, id, session, source="startup"):
    """A Session takes the agent's ID; the Session it replaces may never take it back."""
    agent = state.get("agents", {}).get(id)
    if not agent:
        raise Refused(f"no agent {id} on the bus")
    if session in replaced(agent):
        # Kept as a conflict rather than raised, so the record of the fight is saved, and raised to its lead as a Failure.
        agent.setdefault("conflicts", []).append({"at": stamp(), "session": session})
        from coordinator import failures
        failures.raise_failure(state, id, "session-conflict", f"replaced Session {session} tried to take {id} back; it was refused and must stop")
        return {"id": id, "refused": f"Session {session} was replaced as {id} and may not claim it again; stop now"}
    if agent.get("session") == session:
        move(agent, "running")
        return {"id": id, "session": session, "claimed": False}
    for s in agent["sessions"]:
        if s["id"] == agent.get("session") and not s.get("replaced"):
            s["replaced"] = stamp()
    if session not in sessions_of(agent):
        agent["sessions"].append({"id": session, "claimed": stamp(), "source": source})
    agent["session"] = session
    move(agent, "running", f"Session {session} claimed it")
    return {"id": id, "session": session, "claimed": True, "replaced": [s["id"] for s in agent["sessions"] if s["id"] != session and s.get("replaced")][-1:]}


@op("agent.update")
def _update(state, caller, id, **where):
    agent = state.get("agents", {}).get(id)
    if not agent:
        raise Refused(f"no agent {id} on the bus")
    agent.update({k: v for k, v in where.items() if k in FIELDS})
    return public(agent)


@op("agent.mark")
def _mark(state, caller, id, restore):
    """Whether a full restart brings this agent back (set at shutdown, cleared once it is back)."""
    agent = state.get("agents", {}).get(id)
    if not agent:
        raise Refused(f"no agent {id} on the bus")
    agent["restore"] = bool(restore)
    return {"id": id, "restore": agent["restore"]}


@op("agent.get", writes=False)
def _get(state, caller, id):
    agent = state.get("agents", {}).get(id)
    return public(agent) if agent else None


@op("agent.find", writes=False)
def _find(state, caller, pane=None, session=None):
    for agent in state.get("agents", {}).values():
        if (pane and agent.get("pane") == pane) or (session and session in sessions_of(agent)):
            return public(agent)
    return None


@op("whoami", writes=False)
def _whoami(state, caller):
    if not caller:
        raise Refused("this call carries no agent identity")
    return public(state["agents"][caller["id"]])


@op("where", writes=False)
def _where(state, caller):
    return {a["id"]: {k: a.get(k) for k in ("role", "effort", "lead", "lifecycle", "pane", "cwd", "session")} for a in state.get("agents", {}).values()}


@op("agent.streamed")
def _streamed(state, caller, token_digest):
    """The calling agent's Session opened the bus MCP stream, so it registered Claude Code's list_changed handler and gets
    every changed tool list without a restart. Kept by the launch token it opened with, since each launch issues a fresh one."""
    if not caller:
        return None
    agent = state["agents"][caller["id"]]
    if token_digest not in agent.get("tokens", []):
        raise Refused("that token is not this agent's")
    agent["streamed"] = {"token": token_digest, "at": stamp()}
    return {"id": caller["id"], "streamed": True}


@op("agent.tools", writes=False)
def _tools(state, caller, session):
    """Whether this Session has the bus tools for certain: its agent's claimed current Session, with the bus MCP connection
    on its record, and the stream open under its newest launch token. Only then may the Guard refuse it the coord CLI."""
    found = next((a for a in state.get("agents", {}).values() if session in sessions_of(a)), None)
    if not found or not found.get("mcp") or found.get("session") != session or not found.get("tokens"):
        return False
    return (found.get("streamed") or {}).get("token") == found["tokens"][-1]


def public(agent: dict) -> dict:
    return {k: v for k, v in agent.items() if k != "tokens"}
