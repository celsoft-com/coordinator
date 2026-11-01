"""The one answer to "is the web server up": `status()`, read only from files and ports, so it never waits on the bus it checks.

- **UP:** the server server.json names (its pid alive, holding the bus lock) answers a bus op on its port. The page port is
  reported, never used to decide.
- **RESTARTING** or **STARTING:** the start lock is held by `web restart` or `web start` (and not overdue), or a process holds
  the bus lock and has not published its port yet. "A restart is planned" means exactly this lock is held; the kernel drops
  it when its holder dies.
- **DOWN:** anything else, with why.

Where the server runs (its Herdr pane, page port, local) is `place()`, kept apart from server.json, which the server removes
when it stops, so the pane is still known while it is down.
"""
import fcntl
import json
import os
import socket
import time
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from coordinator import bus, mainlock

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / "tmp" / "web"
START_LOCK = WEB / "start.lock"
PLACE = WEB / "place.json"
PAGE_PORT = 8787

UP, RESTARTING, STARTING, DOWN = "up", "restarting", "starting", "down"
# The exact command that starts the web server again in its own Herdr pane; the Watcher and the Stop hook name it.
RESTART = "mise run coord -- web start"
START_SECONDS = 30
# A planned restart stops then starts, each within START_SECONDS; a start made meanwhile waits for it on the start lock, and
# a start lock held longer than this is stuck, so it no longer keeps the server from reading as down.
RESTART_SECONDS = 2 * START_SECONDS + 15
# How long the bus op that decides UP may take; a server that needs longer is not serving.
PROBE_SECONDS = 2


@dataclass(frozen=True)
class Status:
    state: str
    why: str
    pid: int | None = None
    bus_port: int | None = None
    page_port: int = PAGE_PORT
    page: bool = False
    pane: str | None = None
    local: bool = False

    @property
    def down(self) -> bool:
        return self.state == DOWN


def status() -> Status:
    where = place()
    page_port = where.get("port", PAGE_PORT)
    seen = {"page_port": page_port, "page": listening(page_port), "pane": where.get("pane"), "local": where.get("local", False)}
    found = published()
    if found:
        seen.update(pid=found["pid"], bus_port=found["port"])
        why = answers(found["port"], PROBE_SECONDS)
        if why is None:
            return Status(UP, f"pid {found['pid']} answers on bus port {found['port']}", **seen)
    held = start_holder()
    if held:
        return Status(RESTARTING if "restart" in held else STARTING, f"the start lock is held by {held}", **seen)
    if found:
        return Status(DOWN, f"pid {found['pid']} holds the bus but its port {found['port']} does not answer ({why})", **seen)
    if bus_locked():
        return Status(STARTING, "a process holds the bus and has not published its port yet", **seen)
    return Status(DOWN, "no web server holds the bus", **seen)


def published() -> dict | None:
    """server.json while it names a live server: its pid alive and the bus lock held, so a pid recycled after a crash, or a
    record a server left behind, is never taken for one."""
    try:
        info = json.loads(bus.SERVER.read_text())
    except (FileNotFoundError, ValueError):
        return None
    return info if alive(info.get("pid", 0)) and bus_locked() else None


def answers(port: int, timeout: float | None = None) -> str | None:
    """None once a bus op asked on this port gets its answer, else why it did not."""
    try:
        bus.Remote(port, timeout=timeout).call("read", path=["version"])
    except (OSError, bus.Refused) as e:
        return f"{type(e).__name__}: {e}"
    return None


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def listening(port: int) -> bool:
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(("127.0.0.1", port)) == 0


def _locked(path: Path) -> str | None:
    """What the holder of the file lock at path wrote there while someone holds it, else None; never waits."""
    if not path.exists():
        return None
    with path.open("r") as f:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return f.read().strip() or "another process"
        fcntl.flock(f, fcntl.LOCK_UN)
        return None


def bus_locked() -> bool:
    return _locked(bus.STATE.with_name("lock")) is not None


def start_holder() -> str | None:
    """Who holds the start lock (mainlock's `who since <time>`), unless no one does or it is held past RESTART_SECONDS."""
    held = _locked(START_LOCK)
    if held and " since " in held:
        try:
            since = datetime.fromisoformat(held.rsplit(" since ", 1)[1]).timestamp()
        except ValueError:
            return held
        if time.time() - since > RESTART_SECONDS:
            return None
    return held


@contextmanager
def starting(who: str):
    """Hold the web server's start: `start` and `restart` take it, so two at once never both open a server, and a start
    made during a restart waits for it and finds the server up. status() reads it as STARTING or RESTARTING."""
    try:
        with mainlock.held(START_LOCK, "the web server's start", who, RESTART_SECONDS):
            yield
    except mainlock.Busy as busy:
        raise SystemExit(f"{busy}; run it again once that ends") from None


def place() -> dict:
    """Where the web server runs: its Herdr pane, page port, and whether it is local, as `web start` last recorded it."""
    try:
        return json.loads(PLACE.read_text())
    except (FileNotFoundError, ValueError):
        return {}


def record(pane: str, port: int, local: bool, at: str) -> None:
    PLACE.parent.mkdir(parents=True, exist_ok=True)
    PLACE.write_text(json.dumps({"pane": pane, "port": port, "local": local, "at": at}) + "\n")
