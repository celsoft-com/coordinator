"""The bus: the one authority on system state.

Every piece of state lives in one JSON document. Ops run under a lock and every change is saved before the op returns.
The web server holds the lock for its whole life and serves the ops to every other process on 127.0.0.1:PORT; with no
server running, a process takes the lock for each op itself, so there is only ever one writer.
"""
import copy
import fcntl
import http.client
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from contextlib import contextmanager, nullcontext
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def main_checkout(root: Path) -> Path:
    # Code run from a linked worktree still uses the one bus, which lives in the main checkout's tmp/.
    dotgit = root / ".git"
    if dotgit.is_file():
        gitdir = Path(dotgit.read_text().split("gitdir:", 1)[1].strip())
        return (root / gitdir).resolve().parents[2]
    return root


MAIN = main_checkout(ROOT)
# COORD_BUS_DIR lets a test run a hook script in its own process against a bus of its own.
DIR = Path(os.environ.get("COORD_BUS_DIR") or MAIN / "tmp" / "bus")
STATE = DIR / "state.json"
SERVER = DIR / "server.json"
PORT = 8788
LOCK_WAIT = 10
# A client waits this long for the bus across a web server restart, asking again every LOCK_STEP seconds.
RESTART_WAIT = 30
LOCK_STEP = 1
# How long a client waits for an op's reply; a server op waits its own timeout instead.
TIMEOUT = 30


class Refused(SystemExit):
    """An op that cannot be done; its message goes back to the caller as the reason."""


class NoBus(Refused):
    """There is no bus state yet and this process may not create it."""


class Busy(Refused):
    """The bus did not take the op: its lock stayed held, or its server refused the connection. Nothing ran, so asking again is safe."""


class Unanswered(OSError):
    """The op reached the server but its reply never came back (a timeout, or the connection cut mid-reply): it may have run,
    so it is never asked again, which could apply it twice. An OSError, so every Watcher rides it out like any lost connection."""


class ServerDown(Refused):
    """A server op could not run while server.status() says DOWN; raised by Client.call alone."""


OPS: dict[str, tuple] = {}
# Ops only the web server may run, outside the bus lock since they act on the machine and may take a while: fn(**args), timeout.
SERVER_OPS: dict[str, tuple] = {}
SERVER_DOWN = "the web server is down"


def op(name: str, writes: bool = True):
    def register(fn):
        OPS[name] = (fn, writes)
        return fn
    return register


def server_op(name: str, timeout: float):
    def register(fn):
        SERVER_OPS[name] = (fn, timeout)
        return fn
    return register


def node(state: dict, path: list[str], create: bool = False):
    here = state
    for key in path:
        if not isinstance(here, dict):
            raise Refused(f"bus path {'/'.join(path)} runs through a value")
        if key not in here:
            if not create:
                return None
            here[key] = {}
        here = here[key]
    return here


def parent(state: dict, path: list[str], create: bool = True) -> tuple[dict | None, str]:
    if not path:
        raise Refused("a bus path needs at least one key")
    holder = node(state, path[:-1], create)
    if holder is not None and not isinstance(holder, dict):
        raise Refused(f"bus path {'/'.join(path)} runs through a value")
    return holder, path[-1]


@op("read", writes=False)
def _read(state, caller, path, default=None):
    found = node(state, path)
    return default if found is None else found


@op("write")
def _write(state, caller, path, value):
    holder, key = parent(state, path)
    holder[key] = value
    return value


@op("ensure")
def _ensure(state, caller, path, value):
    holder, key = parent(state, path)
    if key in holder:
        return {"created": False}
    holder[key] = value
    return {"created": True}


@op("merge")
def _merge(state, caller, path, changes, exists=False):
    holder, key = parent(state, path, create=not exists)
    if exists and (holder is None or key not in holder):
        raise Refused(f"nothing at {'/'.join(path)} to update")
    holder.setdefault(key, {}).update(changes)
    return holder[key]


@op("append")
def _append(state, caller, path, entry, exists=False):
    holder, key = parent(state, path, create=not exists)
    if exists and holder is None:
        raise Refused(f"nothing at {'/'.join(path[:-1])}")
    holder.setdefault(key, []).append(entry)
    return entry


@op("tail", writes=False)
def _tail(state, caller, path, limit):
    found = node(state, path) or []
    return found[-limit:] if limit else []


@op("remove")
def _remove(state, caller, path, key):
    found = node(state, path)
    return found.pop(key, None) if isinstance(found, dict) else None


@op("keys", writes=False)
def _keys(state, caller, path):
    found = node(state, path)
    return sorted(found) if isinstance(found, dict) else []


@op("counter")
def _counter(state, caller, path):
    holder, key = parent(state, path)
    holder[key] = holder.get(key, 0) + 1
    return holder[key]


@op("identify", writes=False)
def _identify(state, caller):
    return caller


@op("owner", writes=False)
def _owner(state, caller, session):
    # Which Coordinator, Planner, or Architect a Session belongs to, for a pane Herdr restored without its env.
    for slug, effort in state.get("efforts", {}).items():
        if effort.get("settings", {}).get("session_id") == session:
            return {"effort": slug}
    for slug, plan in state.get("plans", {}).items():
        if plan.get("session", {}).get("session_id") == session:
            return {"plan": slug}
    # The Architect works in the main checkout too, so a bare restore must not make it the Overwatcher.
    if any(a.get("role") == "architect" and a.get("session") == session for a in state.get("agents", {}).values()):
        return {"role": "architect"}
    return {}


def plain(value):
    # Every result crosses a process boundary as JSON on a server, so local results are made the same shape.
    return json.loads(json.dumps(value))


class Local:
    """Runs ops on the state file under its lock: the server's own bus, and every process's when no server is up."""

    def __init__(self, path: Path | None = None, seed: bool = True, wait: float = LOCK_WAIT):
        # Read at call time, not import time, so a process (or test) that moves STATE moves every bus it makes after.
        self.path = path or STATE
        self.lock_path = self.path.with_name("lock")
        self.seed = seed
        self.wait = wait
        self.state: dict | None = None
        self.mtime: int | None = None
        self.mutex = threading.RLock()
        self.held = None

    def hold(self, wait: float = LOCK_WAIT) -> None:
        self.held = self._acquire(wait)
        if self.held is None:
            raise Refused(f"another process holds the bus at {self.path}")

    def _acquire(self, wait: float):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        f = self.lock_path.open("w")
        deadline = time.time() + wait
        while True:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return f
            except BlockingIOError:
                if time.time() >= deadline:
                    f.close()
                    return None
                time.sleep(0.02)

    @contextmanager
    def _locked(self):
        if self.held:
            yield
            return
        f = self._acquire(self.wait)
        if f is None:
            raise Busy(f"the bus is busy: its lock was not free within {self.wait:g} seconds")
        try:
            yield
        finally:
            f.close()

    def _load(self) -> None:
        if self.held and self.state is not None:
            return
        try:
            mtime = self.path.stat().st_mtime_ns
        except FileNotFoundError:
            self.state = {"version": 1}
            moves = []
            if self.seed:
                from coordinator import legacy
                moves = legacy.load(self.state, self.path.parent.parent)
            # The state is saved before any old file moves, so a failure leaves the old files where they were.
            self._save()
            if moves:
                legacy.move(moves, self.path.parent.parent)
            return
        if mtime != self.mtime or self.state is None:
            self.state = json.loads(self.path.read_text())
            self.mtime = mtime

    def _save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        draft = self.path.with_name(f".{self.path.name}.{os.getpid()}")
        with draft.open("w") as f:
            json.dump(self.state, f, ensure_ascii=False, separators=(",", ":"))
            f.flush()
            os.fsync(f.fileno())
        draft.replace(self.path)
        self.mtime = self.path.stat().st_mtime_ns

    def may_create(self) -> bool:
        # A new bus imports the old files in its tmp/, so only landed code in that same checkout may create it:
        # never a linked worktree, whose branch code would otherwise move the live main checkout's state.
        return not self.seed or (not (ROOT / ".git").is_file() and self.path.parent.parent == ROOT / "tmp")

    def call(self, name: str, auth: tuple | None = None, **args):
        """Run one op. auth is (token, session) naming the agent the call comes from; a client process sends its own token."""
        if name not in OPS and name not in SERVER_OPS:
            # Ops registered by modules a plain client may not have imported yet.
            from coordinator import committer, context, launch, limits, stopgate, workqueue  # noqa: F401
        if name in SERVER_OPS:
            # Only the process the bus belongs to (the web server, or a test's own bus) runs these; any other means no server
            # served this call, and the Client decides, by server.status(), whether that is a wait or the server down.
            if self is not _bus:
                raise Busy("no web server served the call")
            return plain(SERVER_OPS[name][0](**args))
        if name not in OPS:
            raise Refused(f"the bus has no op {name}")
        if not self.held and not self.path.exists() and not self.may_create():
            raise NoBus(f"there is no bus at {self.path} yet; only landed code run in that checkout creates it")
        if auth is None and not self.held:
            auth = (os.environ.get("COORD_AGENT_TOKEN"), None)
        fn, writes = OPS[name]
        with self.mutex, self._locked():
            self._load()
            try:
                caller = registry.identify(self.state, *(auth or (None, None)))
                result = plain(fn(self.state, caller, **args))
            except BaseException:
                # The file holds the last good state; a failed op must not leave a half change in memory.
                self.state = self.mtime = None
                raise
            if writes:
                self._save()
            return result


class Remote:
    """Sends ops to the server that holds the bus."""

    def __init__(self, port: int, token: str | None = None, session: str | None = None, timeout: float | None = None):
        self.url = f"http://127.0.0.1:{port}/bus"
        self.token, self.session, self.timeout = token, session, timeout

    def call(self, name: str, auth: tuple | None = None, **args):
        token, session = auth or (self.token, self.session)
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        if session:
            headers["X-Coord-Session"] = session
        body = json.dumps({"op": name, "args": args}).encode()
        request = urllib.request.Request(self.url, data=body, headers=headers, method="POST")
        timeout = self.timeout or (SERVER_OPS[name][1] if name in SERVER_OPS else TIMEOUT)
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                reply = json.loads(response.read())
        except urllib.error.HTTPError as e:
            # The server answered, so the op's outcome is its answer: an error it gave, else a refusal naming the status.
            try:
                reply = json.loads(e.read() or b"{}")
            except (ValueError, OSError, http.client.HTTPException):
                reply = {}
            reply.setdefault("error", f"the bus server answered HTTP {e.code} for {name}")
        except urllib.error.URLError as e:
            # urllib raises this only while connecting and sending, before the server has the whole request, so nothing ran:
            # a refused connection (nothing listens) or one reset before the request was sent (a port that resets).
            reason = "refused the connection" if isinstance(e.reason, ConnectionRefusedError) else f"did not take the request ({e.reason})"
            raise Busy(f"the bus server {reason}") from None
        except (TimeoutError, ConnectionError, http.client.HTTPException, ValueError) as e:
            # Waiting for or reading the reply: the server may have run the op.
            raise Unanswered(f"no reply from the bus for {name} ({type(e).__name__}: {e}); it may have run, so it was not asked again") from None
        if "error" in reply:
            raise Refused(reply["error"])
        return reply["result"]


class Client:
    """The bus for every process but the server. Each call goes to the server while one is published, else to the file
    under its lock, and rides out a server restart: while the old server stops and the new one takes the lock (holding it
    for life) before it publishes its port, a call that could not run is asked again, routed afresh, until RESTART_WAIT.

    Every outcome is one of three: Busy (nothing ran; asked again until the wait runs out), Unanswered (it may have run, so
    never asked twice), or Refused (the op said no). ServerDown is raised here alone: a server op that could not run while
    server.status() says DOWN, at once rather than after the wait."""

    def __init__(self, session: str | None = None, wait: float = RESTART_WAIT):
        self.session, self.wait = session, wait

    def route(self):
        from coordinator import server
        found = server.published()
        if found:
            return Remote(found["port"], os.environ.get("COORD_AGENT_TOKEN"), self.session)
        global _local
        _local = _local or Local(wait=LOCK_STEP)
        return _local

    def call(self, name: str, auth: tuple | None = None, **args):
        deadline = time.monotonic() + self.wait
        while True:
            try:
                return self.route().call(name, auth, **args)
            except Busy as e:
                if name in SERVER_OPS:
                    from coordinator import server
                    if (now := server.status()).down:
                        raise ServerDown(f"{SERVER_DOWN}: {now.why}") from None
                if time.monotonic() >= deadline:
                    raise Busy(f"{e}, for {self.wait:g} seconds") from None
                time.sleep(0.2)


_bus: Local | None = None
_local: Local | None = None


def get(session: str | None = None):
    """The bus for this process: its own when it is the server (or a test), else the server's, else the file under its lock."""
    if _bus is not None:
        return _bus
    return Client(session)


def call(name: str, **args):
    return get().call(name, **args)


def read(path: list[str], default=None):
    return call("read", path=path, default=default)


def write(path: list[str], value) -> None:
    call("write", path=path, value=value)


def merge(path: list[str], changes: dict, exists: bool = False) -> dict:
    return call("merge", path=path, changes=changes, exists=exists)


def append(path: list[str], entry, exists: bool = False) -> None:
    call("append", path=path, entry=entry, exists=exists)


def tail(path: list[str], limit: int) -> list:
    return call("tail", path=path, limit=limit)


def remove(path: list[str], key: str):
    return call("remove", path=path, key=key)


def keys(path: list[str]) -> list[str]:
    return call("keys", path=path)


def ensure(path: list[str], value) -> bool:
    return call("ensure", path=path, value=value)["created"]


def counter(path: list[str]) -> int:
    return call("counter", path=path)


def become_server() -> Local:
    """Called once by the web server: it holds the bus from here on, keeping state in memory."""
    global _bus
    holder = Local()
    holder.hold()
    holder.call("read", path=[])
    _bus = holder
    return holder


# server.json's state while its server stops: no client is routed to it (server.published), and status() reads it as DOWN.
STOPPING = "stopping"


def publish(port: int) -> None:
    SERVER.parent.mkdir(parents=True, exist_ok=True)
    SERVER.write_text(json.dumps({"pid": os.getpid(), "port": port}) + "\n")


def withdraw() -> None:
    """Mark server.json stopping while it still names this process, the first thing a stopping server does, so every client
    is routed under the lock (Busy, asked again) until the next server publishes, never to the port this one gives away."""
    try:
        info = json.loads(SERVER.read_text())
    except (FileNotFoundError, ValueError):
        return
    if info.get("pid") == os.getpid():
        draft = SERVER.with_name(f".{SERVER.name}.{os.getpid()}")
        draft.write_text(json.dumps({**info, "state": STOPPING}) + "\n")
        draft.replace(SERVER)


def unpublish() -> None:
    """Remove server.json as the server stops, while it still names this process, so no later process routes to its pid."""
    try:
        if json.loads(SERVER.read_text()).get("pid") == os.getpid():
            SERVER.unlink()
    except (FileNotFoundError, ValueError):
        pass


def snapshot() -> dict:
    return copy.deepcopy(read([], {}))


from coordinator import blocked, diagram, failures, holds, lifecycle, liveness, pages, plangate, readiness, registry, reports, routing, usage, wake  # noqa: E402,F401  register their ops; they import op and Refused from here

