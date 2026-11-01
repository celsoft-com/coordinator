"""The web server's one owner: whether it is up (`status()`), and its whole lifecycle (`start`, `stop`, `restart`, `serve`).

**Status.** `status()` is read only from files and ports, so it never waits on the bus it checks.
- **UP:** the server server.json names (its pid alive, holding the bus lock, not stopping) answers a bus op on its port. The
  page port is reported, never used to decide.
- **RESTARTING** or **STARTING:** the start lock is held by `web restart` or `web start` (and not overdue), or a process holds
  the bus lock and has not published its port yet. "A restart is planned" means exactly this lock is held; the kernel drops
  it when its holder dies.
- **DOWN:** anything else, with why, a server that is stopping included.

Where the server runs (its Herdr pane, page port, local) is `place()`, kept apart from server.json, which the server marks
stopping and then removes as it stops, so the pane is still known while it is down.

**The restart protocol, in order** (each step is one function here; nothing outside this module relies on the order):
1. `restart` closes the stop gate (no Landing or change to main is under way), takes the start lock (RESTARTING), and holds
   the bus port's hand-off (handoff.hold).
2. It sends SIGTERM. The stopping server (`_stopping`) stops accepting bus connections, marks server.json stopping
   (`bus.withdraw`) so no client is routed to it any more (each rides it out under the lock, Busy, until the next server
   publishes), gives its listening socket to the holder, finishes the requests it already took, and only then closes its
   page port and exits, freeing the bus lock.
3. `restart` waits for the page port to close, which therefore means the bus port is handed off and drained; it never waits
   on the old process, since no client is routed to it (only a server from before this protocol, which never marks itself
   stopping, is waited for until it exits).
4. It starts the next server in the same pane (`start_held`). That server (`serve`) takes the bus lock once the old one is
   gone, takes the held socket with the calls queued on it, checks its own port answers a bus op, starts its jobs, publishes
   server.json last, and only then opens its page port.
5. `restart` reports restarted once the new server answers a bus op, and lets go of the start lock and the hand-off.
"""
import fcntl
import json
import os
import shlex
import signal
import socket
import subprocess
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from coordinator import bus, handoff, herdr, mainlock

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
    if gone := leaving():
        return Status(DOWN, f"pid {gone['pid']} is stopping", pid=gone["pid"], **seen)
    if bus_locked():
        return Status(STARTING, "a process holds the bus and has not published its port yet", **seen)
    return Status(DOWN, "no web server holds the bus", **seen)


def _record() -> dict | None:
    try:
        info = json.loads(bus.SERVER.read_text())
    except (FileNotFoundError, ValueError):
        return None
    return info if alive(info.get("pid", 0)) and bus_locked() else None


def published() -> dict | None:
    """server.json while it names a live server that serves: its pid alive and the bus lock held, so a pid recycled after a
    crash, or a record a server left behind, is never taken for one, and not stopping, so no client is routed to it."""
    info = _record()
    return info if info and info.get("state") != bus.STOPPING else None


def leaving() -> dict | None:
    """server.json while the server it names is stopping: it gave its port away, or is closing it, and serves no new call."""
    info = _record()
    return info if info and info.get("state") == bus.STOPPING else None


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


def url(port: int, local: bool) -> str:
    from coordinator import web
    return f"http://127.0.0.1:{port}/" if local else web.public_url(port)


def server_command(port: int, local: bool = False) -> str:
    serve_ = f"mise run -q coord -- web serve --port {port}" + (" --local" if local else "")
    # The pane shows the server's lines, and events.log keeps them for `web follow`.
    return f"cd {shlex.quote(str(ROOT))} && {serve_} 2>&1 | tee -a {shlex.quote(str(WEB / 'events.log'))}"


def where() -> dict:
    """Where the web server runs (place()); before the first start that writes it, the bus record older code kept."""
    found = place()
    if found:
        return found
    try:
        return bus.read(["server"]) or {}
    except (OSError, bus.Refused):
        return {}


def server_pane() -> str:
    """The pane the server last ran in, while it is back at a bare shell; else a new tab beside the Overwatcher."""
    pane = where().get("pane")
    try:
        if pane and herdr.bare_shell(pane):
            return pane
    except herdr.HerdrError:
        pass
    # Beside the Overwatcher whoever starts it (the Maintainer runs bring-ups), else in the caller's own workspace.
    overwatcher = (bus.call("agent.get", id="overwatch") or {}).get("pane")
    try:
        workspace = herdr.workspace_of(overwatcher) if overwatcher else None
    except herdr.HerdrError:
        workspace = None
    workspace = workspace or os.environ.get("HERDR_WORKSPACE_ID")
    if not workspace:
        raise SystemExit("no Herdr workspace to open the web server in: the Overwatcher's pane is unknown, so run this from a Herdr pane")
    return herdr.create_tab(workspace, str(ROOT), "web", {})[1]


def start(port: int, local: bool = False) -> dict:
    with starting("a web start"):
        return start_held(port, local)


def start_held(port: int, local: bool) -> dict:
    """Start the server in its pane; started only once its page port listens and its bus answers a bus op."""
    found = published()
    if found and not answers(found["port"], PROBE_SECONDS):
        return {"web": "already running", **where(), "port": port, "url": url(port, where().get("local", local))}
    if found:
        raise SystemExit(f"the web server (pid {found['pid']}) holds the bus but its bus does not answer; stop it and start it again: {RESTART}")
    if listening(port):
        raise SystemExit(f"port {port} is held by another process (an older foreground `coord web`?); stop it first")
    WEB.mkdir(parents=True, exist_ok=True)
    pane = server_pane()
    from coordinator.effort import now
    record(pane, port, local, now())
    herdr.run_in(pane, server_command(port, local))
    for _ in range(int(START_SECONDS / 0.25)):
        if listening(port):
            break
        time.sleep(0.25)
    else:
        raise SystemExit(f"web server did not start within {START_SECONDS}s; read Herdr pane {pane}")
    found = published()
    why = answers(found["port"], PROBE_SECONDS) if found else "it published no bus port"
    if why:
        raise SystemExit(f"the new web server serves its page but its bus does not answer ({why}); stop it and start it again: {RESTART}")
    return {"web": "started", "pane": pane, "port": port, "url": url(port, local)}


def settle(pane: str | None, wait: float = 5) -> None:
    """Give the server's pane a moment to come back to a bare shell once its port is free, so the start reuses it."""
    for _ in range(int(wait / 0.25)):
        try:
            if not pane or herdr.bare_shell(pane):
                return
        except herdr.HerdrError:
            return
        time.sleep(0.25)


def restart(port: int | None = None, local: bool | None = None, wait: float = 0) -> dict:
    """Stop the web server and start it again in its pane, by the protocol in this module's docstring. Refused, as `stop`
    is, while a Landing or a change to main is under way, waiting up to `wait` seconds for it to end. Restarted only once
    the new server answers a bus op; else it says why, and once this process is gone the outage shows."""
    from coordinator import web
    held = where()
    port = port or held.get("port", web.PORT)
    local = held.get("local", False) if local is None else local
    with closed("a web restart", wait) as kill, starting("a web restart"), handoff.hold():
        stopped = kill(port)
        # The page port closes only once the bus port is handed off and drained; a server from before the protocol marked
        # itself stopping is still routed to until it exits, which this alone waits for.
        for _ in range(int(START_SECONDS / 0.25)):
            if not listening(port) and (published() or {}).get("pid") != stopped.get("pid"):
                break
            time.sleep(0.25)
        else:
            raise SystemExit(f"the web server on port {port} (pid {stopped.get('pid')}) did not stop within {START_SECONDS}s")
        settle(held.get("pane"))
        started = start_held(port, local)
    return {**started, "web": "restarted", "stopped": stopped.get("pid")}


def stop(port: int = PAGE_PORT, wait: float = 0) -> dict:
    """SIGTERM to the server server.json names; the pane stays recorded, so the next start reopens the server in it.
    Refused, naming each one and its step, while a Landing or a change to main is under way in the server, waiting up to
    `wait` seconds for them to end (stopgate)."""
    with closed("a web stop", wait) as kill:
        return kill(port)


# How often a stop waiting with --wait asks the server's stop gate again.
GATE_POLL = 1.0


@contextmanager
def closed(who: str, wait: float):
    """Close the running server's stop gate for `who`, waiting up to `wait` seconds for what is under way, then give the
    kill to use; reopened when the block fails before the kill is sent, so a refused or failed stop leaves the server as it was."""
    found = published()
    shut = bool(found) and _close_gate(who, wait)
    sent = []

    def kill(_port: int) -> dict:
        if not (found := published()):
            return {"web": "not running"}
        sent.append(found["pid"])
        os.kill(found["pid"], signal.SIGTERM)
        return {"web": "stopped", "pid": found["pid"], "pane": where().get("pane")}

    try:
        yield kill
    except BaseException:
        if shut and not sent:
            try:
                bus.call("web.reopen")
            except (bus.Refused, OSError):
                pass
        raise


def _close_gate(who: str, wait: float) -> bool:
    """Whether the gate was closed: False when no server answers, since there is nothing under way to cut off, or when the
    server predates the gate (no op web.close)."""
    deadline = time.monotonic() + wait
    while True:
        try:
            bus.call("web.close", who=who)
            return True
        except bus.ServerDown:
            return False
        except bus.Refused as refused:
            if str(refused) == "the bus has no op web.close":
                return False
            if time.monotonic() >= deadline:
                raise SystemExit(f"{refused}; run it again once it ends, or pass --wait SECONDS"
                                 + (f" (waited {wait:g} seconds)" if wait else "")) from None
            time.sleep(GATE_POLL)


def serve(port: int, local: bool = False) -> None:
    """Run the web server in this process: the bus first (it publishes itself last), then the page; on SIGTERM, the bus
    hands off (`_stopping`) before the page's port closes, so a restart waiting on that port starts the next one after."""
    from coordinator import busserver, status, web
    from coordinator.watch import fmt
    name = None if local else web.tailscale_name()
    if name:
        proc = subprocess.run(["tailscale", "serve", "--bg", f"--https={web.SERVE_PORT}", f"http://127.0.0.1:{port}"], capture_output=True, text=True)
        if proc.returncode != 0:
            print(fmt(web="tailscale-serve-failed", error=(proc.stderr or proc.stdout).strip()[:200]), flush=True)
    # The web server is the bus: it holds the state in memory and serves it to every other process. The bus is up before
    # the page's port, so `start`, which waits on that port, never restores an agent before the server can start it.
    bus_server = busserver.start(bus.PORT if port == web.PORT else 0)
    page = web.make_server(port, name)
    # Agent status lines are written in the background, so a page poll only ever reads them.
    threading.Thread(target=status.loop, daemon=True).start()
    print(fmt(web="serving", url=web.public_url(port)), flush=True)
    try:
        serve_until_stopped(page, lambda: _stopping(bus_server))
    finally:
        bus.unpublish()


def _stopping(bus_server) -> bool:
    """The stopping server's half of the protocol: stop accepting, mark server.json stopping so no client is routed here,
    give the listening socket to a restart holding the port, and finish the requests already taken; True when a restart
    took the socket, so callers meanwhile wait for the next server instead of being refused."""
    bus_server.shutdown()
    bus.withdraw()
    given = handoff.give(bus_server.socket)
    bus_server.answering.drained(DRAIN_SECONDS)
    return given


# A stopping server answers the requests it already took for up to this long before it exits and frees the bus lock.
DRAIN_SECONDS = 10


class Stopped(Exception):
    """SIGTERM, which `web stop` sends: a clean stop, not a crash."""


def _stopped(signum, frame):
    raise Stopped


def serve_until_stopped(page, then=None) -> None:
    """Serve until `web stop`'s SIGTERM, then return so the process exits 0: its pane and events.log then show no task
    error beside the stop, which only a real crash (a nonzero exit) still prints. `then` runs before this port closes."""
    from coordinator.watch import fmt
    previous = signal.signal(signal.SIGTERM, _stopped)
    try:
        page.serve_forever()
    except Stopped:
        if then:
            then()
        print(fmt(web="stopped"), flush=True)
    finally:
        signal.signal(signal.SIGTERM, previous)
        page.server_close()
