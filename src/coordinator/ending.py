"""One way to end a Session: type /exit, wait for Claude to leave the pane, fall back to SIGTERM, and record the Lifecycle move.

The Reaper, the Throttle's Hard Limit, `coord stop`, retire, and every other path that ends a Session go through end(), so
how a Session ends, and what the bus records about it, is decided here once.
"""
import os
import signal
import time

from coordinator import herdr, screen, setup
from coordinator.agents import AgentError

EXIT_SECONDS = 60
TERM_SECONDS = 10
# Ends that pass through stopping. Never reaped or throttled: the waker settles a stopping agent with an empty pane as
# stopped, from which neither move is allowed.
STOPPING = ("stopped", "retired")


def end(pane: str | None, agent: str | None = None, to: str | None = None, why: str = "", *,
        pid: int | None = None, interrupt: bool = False, seconds: float = EXIT_SECONDS) -> str:
    """End the Claude Session in pane and, once it is gone, move agent (its Agent ID, when the bus knows it) to `to` with why.

    interrupt presses Escape first, cutting off a turn in progress (the Throttle's Hard Limit); otherwise /exit waits on
    no turn. Claude's exit Dialog about running background work (Monitors, shells) is answered "Exit and stop tasks" as
    soon as it shows, so no end waits on it. A Session still there after `seconds` gets SIGTERM, on pid when given, else on the pane's claude process.
    Returns how it ended: "absent" (no Session was running), "exited" (/exit), or "terminated" (SIGTERM). Raises
    AgentError, recording no end, when the Session outlives SIGTERM too. A move to "stopped" or "retired" passes through
    "stopping", so while the Session leaves its pane the bus already says the system is ending it on purpose.
    """
    if to in STOPPING and agent:
        setup.end(agent, "stopping", why)
    how = exit_session(pane, pid, interrupt, seconds)
    if agent and to:
        setup.end(agent, to, why)
    return how


def exit_session(pane: str | None, pid: int | None, interrupt: bool, seconds: float) -> str:
    if not _running(pane, pid):
        return "absent"
    try:
        if interrupt:
            herdr.send_keys(pane, ["escape"])
        herdr.prompt(pane, "/exit")
    except herdr.HerdrError:
        pass
    if _wait(pane, pid, seconds):
        return "exited"
    if target := pid or _claude_pid(pane):
        signal_pid(target, signal.SIGTERM)
        if _wait(pane, pid, TERM_SECONDS):
            return "terminated"
    raise AgentError(f"the Session in {pane or f'pid {pid}'} did not exit within {seconds:.0f}s, nor after SIGTERM")


def _running(pane: str | None, pid: int | None) -> bool:
    if pid:
        try:
            os.kill(pid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
    return bool(pane and herdr.agent_by_pane(pane))


def _wait(pane: str | None, pid: int | None, seconds: float) -> bool:
    deadline = time.monotonic() + seconds
    answered = False
    while time.monotonic() < deadline:
        time.sleep(0.5)
        if not _running(pane, pid):
            return True
        if pane and not answered:
            answered = _stop_tasks(pane)
    return not _running(pane, pid)


def _stop_tasks(pane: str) -> bool:
    """Answer Claude's exit Dialog with "Exit and stop tasks" when the pane shows it; True once answered."""
    try:
        d = screen.dialog(herdr.visible(pane))
        if not d or d["kind"] != "exit":
            return False
        herdr.send_keys(pane, screen.keys_to(d, next(o for o in d["options"] if o["label"] == screen.STOP_TASKS)))
        return True
    except herdr.HerdrError:
        return False


def _claude_pid(pane: str | None) -> int | None:
    if not pane:
        return None
    try:
        procs = herdr.call("pane", "process-info", "--pane", pane)["process_info"].get("foreground_processes", [])
    except (herdr.HerdrError, KeyError):
        return None
    return next((p["pid"] for p in procs if p.get("argv0") == "claude" or p.get("name") == "claude"), None)


def signal_pid(pid: int, sig: int) -> None:
    try:
        os.kill(pid, sig)
    except ProcessLookupError:
        pass
