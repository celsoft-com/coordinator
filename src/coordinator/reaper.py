"""The Reaper: a server job that ends any Session idle at its prompt for IDLE_SECONDS, leaving its pane at a shell.

It reads the bus, not the machine: which agents may be reaped from their bus records (lifecycle.reapable), whether one
sits at its prompt from the bus's mirror of Herdr, and how long from its last sign of life (`seen`). A Session the bus
does not know is never reaped. Reaping is the Lifecycle move to `reaped`, made through ending.end, the one way to end a
Session. While the LaunchAgent's Reaper (harness/jobs/reaper/claude-reaper) holds its lock, this one never acts.
"""
import fcntl
import os
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from coordinator import bus, ending, mirror
from coordinator.agents import AgentError
from coordinator.lifecycle import reapable

IDLE_SECONDS = 3600
INTERVAL_SECONDS = 60
CLAIM_SECONDS = 30
AT_PROMPT = ("idle", "done")
LAUNCHAGENT_LOCK = Path.home() / ".local" / "state" / "claude-reaper" / "pid"


def due(agents: dict, view: dict, now: float) -> list[dict]:
    """The agents to reap: reapable, shown by Herdr at their prompt in their own pane, and silent for IDLE_SECONDS."""
    if not view.get("ok"):
        return []
    panes = {a["pane_id"]: a for a in view.get("agents", [])}
    found = []
    for agent in agents.values():
        here = panes.get(agent.get("pane"))
        if not reapable(agent) or agent.get("dialog") or not here or here.get("agent_status") not in AT_PROMPT:
            continue
        # A different Session in its pane is not this agent's to end.
        if agent.get("session") and (here.get("agent_session") or {}).get("value") not in (None, agent["session"]):
            continue
        since = max((datetime.fromisoformat(t).timestamp() for t in (agent.get("seen"), agent.get("lifecycle_at")) if t), default=now)
        if now - since >= IDLE_SECONDS:
            found.append({"id": agent["id"], "pane": agent["pane"], "minutes": int((now - since) // 60)})
    return found


def step() -> dict:
    """One pass: reap every agent due, checked again against a fresh mirror first; skipped while the LaunchAgent's Reaper runs."""
    with exclusive() as mine:
        if not mine:
            return {"skipped": "the LaunchAgent's Reaper holds its lock"}
        if not due(bus.read(["agents"], {}), mirror.view(), time.time()):
            return {"reaped": []}
        reaped, errors = [], {}
        for agent in due(bus.read(["agents"], {}), mirror.refresh(), time.time()):
            try:
                ending.end(agent["pane"], agent["id"], "reaped", f"idle at its prompt for {agent['minutes']} minutes")
                reaped.append(agent["id"])
            except AgentError as e:
                errors[agent["id"]] = str(e)
        return {"reaped": reaped, **({"errors": errors} if errors else {})}


@contextmanager
def exclusive():
    """Yields True while no LaunchAgent's Reaper holds its lock, holding it so none starts mid-pass; never creates its state."""
    try:
        fd = os.open(LAUNCHAGENT_LOCK, os.O_RDWR)
    except FileNotFoundError:
        yield True
        return
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        yield False
        return
    try:
        yield True
    finally:
        os.close(fd)


def claim() -> None:
    """Block until no LaunchAgent's Reaper is running, so the server's never acts beside it."""
    while True:
        with exclusive() as mine:
            if mine:
                return
        time.sleep(CLAIM_SECONDS)
