"""Context health: each Session's age and compactions on the bus, and a Rotation started when one is due.

The waker loop measures every running agent's transcript when it changed (reading only what is new) and keeps the
result on the agent's record. A Session is due for Rotation after ROTATE_COMPACTIONS compactions or ROTATE_SECONDS of
age. The bus starts the Rotation itself, through `coord rotate`, once a due Roster agent is at rest: Herdr shows it idle
or done and its Inbox is read. A Rotation that is refused (unsaved work, say) is told to the agent's lead and tried again
after RETRY_SECONDS. Coordinators, Planners, and the Overwatcher show as due but are not rotated by the bus.
"""
import json
import threading
import time
from datetime import datetime, timezone

from coordinator import agents, bus, holds
from coordinator.bus import op

ROTATE_COMPACTIONS = agents.ROTATE_COMPACTIONS
ROTATE_SECONDS = agents.ROTATE_SECONDS
RETRY_SECONDS = 1800
ROTATED_BY_BUS = ("repo", "review", "quality", "maintenance", "harness", "maintainer")
AT_REST = ("idle", "done")


def measure(cwd: str, session: str, before: dict | None) -> dict | None:
    """Age and compactions from the transcript, reading only the lines added since the last measure."""
    path = agents.transcript(cwd, session)
    if not path.exists():
        return None
    stat = path.stat()
    before = before if (before or {}).get("session") == session and before.get("offset", 0) <= stat.st_size else {}
    if before.get("mtime") == stat.st_mtime and before.get("size") == stat.st_size:
        return before
    started, compactions = before.get("started"), before.get("compactions", 0)
    with path.open("rb") as f:
        f.seek(before.get("offset", 0))
        chunk = f.read()
    whole = chunk[: chunk.rfind(b"\n") + 1]
    for raw in whole.decode(errors="replace").splitlines():
        if started is None and '"timestamp"' in raw:
            try:
                started = json.loads(raw).get("timestamp")
            except ValueError:
                pass
        if "compact_boundary" in raw:
            try:
                compactions += json.loads(raw).get("subtype") == "compact_boundary"
            except ValueError:
                pass
    return {"session": session, "started": started, "compactions": compactions, "offset": before.get("offset", 0) + len(whole),
            "mtime": stat.st_mtime, "size": stat.st_size}


def age_seconds(started: str | None, now: float) -> float:
    return now - datetime.fromisoformat(started.replace("Z", "+00:00")).timestamp() if started else 0.0


def due(c: dict, now: float) -> bool:
    return c.get("compactions", 0) >= ROTATE_COMPACTIONS or age_seconds(c.get("started"), now) > ROTATE_SECONDS


@op("context.save")
def _save(state, caller, id, context):
    agent = state.get("agents", {}).get(id)
    if agent:
        agent["context"] = {**agent.get("context", {}), **context}
    return {"id": id}


@op("context.plan", writes=False)
def _plan(state, caller, now):
    measure_these, rotate = [], []
    panes = {a["pane_id"]: a.get("agent_status") for a in state.get("herdr", {}).get("agents", [])}
    for agent in state.get("agents", {}).values():
        if agent.get("lifecycle") != "running" or not agent.get("session") or not agent.get("cwd") or agent.get("kind", "claude") != "claude":
            continue
        c = agent.get("context") or {}
        measure_these.append({"id": agent["id"], "cwd": agent["cwd"], "session": agent["session"], "before": c})
        rotation = c.get("rotation") or {}
        waited = not rotation.get("tried") or age_seconds(rotation["tried"], now) >= RETRY_SECONDS
        unread = any(not m.get("read") for m in state.get("inbox", {}).get(agent["id"], []))
        at_rest = panes.get(agent.get("pane")) in AT_REST and not unread and not holds.unreachable(state, agent)
        if agent["role"] in ROTATED_BY_BUS and c.get("session") == agent["session"] and due(c, now) and at_rest and not rotation.get("running") and waited:
            rotate.append({"id": agent["id"], "effort": agent.get("effort", ""), "compactions": c.get("compactions", 0)})
    return {"measure": measure_these, "rotate": rotate}


def rotate(agent_id: str, effort: str) -> None:
    """Run one Rotation through `coord rotate`, recording how it went on the agent's record."""
    import argparse
    from coordinator import cli
    from coordinator.effort import now
    bus.call("context.save", id=agent_id, context={"rotation": {"running": now(), "tried": now()}})
    try:
        cli.cmd_rotate(argparse.Namespace(effort=effort or None, agent=agent_id, force=False))
        bus.call("context.save", id=agent_id, context={"rotation": {"done": now(), "tried": now()}})
    except (SystemExit, Exception) as e:
        bus.call("context.save", id=agent_id, context={"rotation": {"blocked": str(e), "tried": now()}})
        lead = (bus.call("agent.get", id=agent_id) or {}).get("lead")
        if lead:
            bus.call("publish", type="lifecycle", agent=agent_id, text=f"A Rotation of {agent_id} is due but was refused: {e}. Clear the reason (have it commit, say); the bus tries again in {RETRY_SECONDS // 60} minutes.")


def step(now: float | None = None, background: bool = True) -> dict:
    now = now or time.time()
    plan = bus.call("context.plan", now=now)
    for m in plan["measure"]:
        measured = measure(m["cwd"], m["session"], m["before"])
        if measured and measured != m["before"]:
            bus.call("context.save", id=m["id"], context=measured)
    started = []
    # Rotations are decided on what was just measured.
    for r in bus.call("context.plan", now=now)["rotate"]:
        if background:
            threading.Thread(target=rotate, args=(r["id"], r["effort"]), daemon=True).start()
        else:
            rotate(r["id"], r["effort"])
        started.append(r["id"])
    return {"measured": len(plan["measure"]), "rotating": started}


def facts(record: dict | None, now: float | None = None) -> dict:
    """What the Web Page and status show about one agent's Session: its age, compactions, and whether a Rotation is due."""
    c = (record or {}).get("context") or {}
    if not c.get("started"):
        return {}
    now = now or datetime.now(timezone.utc).timestamp()
    return {"age": agents.age(age_seconds(c["started"], now)), "compactions": c.get("compactions", 0), **({"rotate_due": "yes"} if due(c, now) else {})}
