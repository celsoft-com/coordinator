"""The Reaper: a server job that ends any Session idle at its prompt for IDLE_SECONDS, leaving its pane at a shell.

It reads the bus where the bus knows: which agents may be reaped from their bus records (lifecycle.reapable), whether one
sits at its prompt from the bus's mirror of Herdr, how long from its last sign of life (`seen`), and whether it still runs
child processes (a test run, a Monitor) from the Throttle's newest sample of each Claude process tree. Only background
tasks named in Claude's footer are not on the bus, so that last check reads the pane. A Session the bus does not know is
never reaped. Reaping is the Lifecycle move to `reaped`, made through ending.end, the one way to end a
Session. While the LaunchAgent's Reaper (harness/jobs/reaper/claude-reaper) holds its lock, this one never acts.
"""
import fcntl
import os
import re
import time
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path

from coordinator import bus, ending, herdr, limits, mirror
from coordinator.agents import AgentError
from coordinator.lifecycle import reapable

IDLE_SECONDS = 3600
INTERVAL_SECONDS = 60
CLAIM_SECONDS = 30
AT_PROMPT = ("idle", "done")
# Claude's footer while background work runs at its prompt: "2 background tasks", "1 shell", "1 monitor".
BACKGROUND = re.compile(r"\b\d+\s+(background\s+tasks?|shells?|monitors?|bash)\b", re.I)
LAUNCHAGENT_LOCK = Path.home() / ".local" / "state" / "claude-reaper" / "pid"


def due(agents: dict, view: dict, now: float, latest: dict | None) -> list[dict]:
    """The agents to reap: reapable, shown by Herdr at their prompt in their own pane, silent for IDLE_SECONDS, and with no
    child process in the Throttle's newest sample (latest); with no fresh sample, no agent is known to be free of them."""
    if not view.get("ok") or not latest or now - datetime.fromisoformat(latest["at"]).timestamp() > limits.STALE_SECONDS:
        return []
    panes = {a["pane_id"]: a for a in view.get("agents", [])}
    trees = {a.get("pane"): a for a in latest.get("agents", []) if a.get("pane")}
    found = []
    for agent in agents.values():
        here = panes.get(agent.get("pane"))
        if not reapable(agent) or agent.get("dialog") or not here or here.get("agent_status") not in AT_PROMPT:
            continue
        # Its Claude's own process is one; any more is work it started that still runs.
        if trees.get(agent["pane"], {}).get("procs", 2) > 1:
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
        if not due(bus.read(["agents"], {}), mirror.view(), time.time(), latest()):
            return {"reaped": []}
        reaped, kept, errors = [], {}, {}
        for agent in due(bus.read(["agents"], {}), mirror.refresh(), time.time(), latest()):
            if busy := background(agent["pane"]):
                kept[agent["id"]] = busy
                continue
            try:
                ending.end(agent["pane"], agent["id"], "reaped", f"idle at its prompt for {agent['minutes']} minutes")
                reaped.append(agent["id"])
            except AgentError as e:
                errors[agent["id"]] = str(e)
        return {"reaped": reaped, **({"kept": kept} if kept else {}), **({"errors": errors} if errors else {})}


def latest() -> dict | None:
    return bus.read(["throttle", "latest"])


def background(pane: str) -> str | None:
    """Why a Session at its prompt is still busy by its footer (background tasks, shells, monitors), or None."""
    try:
        screen = herdr.visible(pane)
    except herdr.HerdrError as e:
        return f"its screen could not be read: {e}"
    lines = screen.rstrip().splitlines()
    rules = [i for i, line in enumerate(lines) if line.lstrip().startswith("─")]
    found = BACKGROUND.search("\n".join(lines[rules[-1] + 1:]) if rules else screen)
    return f"background work: {found.group(0)}" if found else None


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
