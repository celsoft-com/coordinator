import importlib
import os
import pkgutil
import sys
import tempfile
import threading
import time
from pathlib import Path

# No test may ever reach the live bus or the live tmp/. Before anything imports coordinator, the bus is pointed at a
# sandbox, and every module path under tmp/ (the checkout's or the main checkout's) is moved into it, for the life of the
# process: a fixture undoes only its own patches, and a thread a test left running must still land here, never live.
SANDBOX = Path(tempfile.mkdtemp(prefix="coord-tests-"))
os.environ["COORD_BUS_DIR"] = str(SANDBOX / "bus")

import pytest  # noqa: E402

import coordinator  # noqa: E402
from coordinator import actions, bus, cli, effort as effort_mod, ending, herdr, heartbeat, install, limits, status, throttle  # noqa: E402

LIVE_TMP = (bus.ROOT / "tmp", bus.MAIN / "tmp")


def live_paths():
    """Every module-level path in coordinator that points into a live tmp/: (module, name, path)."""
    for info in pkgutil.iter_modules(coordinator.__path__):
        module = importlib.import_module(f"coordinator.{info.name}")
        for name, value in vars(module).items():
            if isinstance(value, Path) and any(value == root or root in value.parents for root in LIVE_TMP):
                yield module, name, value


for _module, _name, _path in list(live_paths()):
    _root = next(root for root in LIVE_TMP if _path == root or root in _path.parents)
    setattr(_module, _name, SANDBOX / _path.relative_to(_root))
bus._local = None

_remote_init = bus.Remote.__init__


def _no_live_server(self, port, *args, **kwargs):
    if port == bus.PORT:
        raise AssertionError(f"a test reached the live bus server on port {port}")
    _remote_init(self, port, *args, **kwargs)


bus.Remote.__init__ = _no_live_server


@pytest.fixture(autouse=True)
def private_maintenance(tmp_path, monkeypatch):
    # Maintenance Efforts are created on demand, so no test may write them into the checkout's tmp/.
    monkeypatch.setattr(effort_mod, "MAINTENANCE", tmp_path / "maintenance")
    # Effort folders too: a test that created an Effort without the dirs fixture once wrote tmp/efforts/conv into the live main checkout.
    monkeypatch.setattr(effort_mod, "EFFORTS", tmp_path / "efforts")
    monkeypatch.setattr(effort_mod, "OVERWATCH", tmp_path / "overwatch")
    monkeypatch.setattr(effort_mod, "HARNESS", tmp_path / "harness")
    monkeypatch.setattr(effort_mod, "ARCHITECT", tmp_path / "architect")
    monkeypatch.setattr(throttle, "STATE", tmp_path / "throttle")
    monkeypatch.setattr(throttle, "HISTORY", tmp_path / "throttle" / "history")
    monkeypatch.setattr(heartbeat, "_last", {})
    monkeypatch.setattr(heartbeat, "BEAT_EVERY", 0)
    monkeypatch.setattr(limits, "STATE", tmp_path / "throttle")
    # A start with no fresh Throttle level is refused at once rather than after waiting for a first sample.
    monkeypatch.setattr(limits, "FRESH_WAIT", 0)
    # Tests run from inside Coordinator, Planner, and Herdr Sessions, whose env would otherwise pick the Effort, pane, or LLM key.
    for name in ("COORD_AGENT_ID", "COORD_AGENT_TOKEN", "COORD_EFFORT", "COORD_PLAN", "COORD_ROLE", "COORD_WORKTREE_ADD", "HERDR_ENV", "HERDR_PANE_ID", "HERDR_TAB_ID",
                 "HERDR_WORKSPACE_ID", "OPENROUTER_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    # The install writes to ~/Library and drives launchctl, so tests get a temp home and fail on a real launchctl call.
    monkeypatch.setattr(install, "HOME", tmp_path / "home")
    monkeypatch.setattr(install, "RECORD", tmp_path / "install" / "record.json")
    monkeypatch.setattr(install, "launchctl", lambda *args: pytest.fail(f"a test ran launchctl {' '.join(args)} for real"))
    # The Hard Limit is live in throttle.toml, so a test that reaches a real exit fails instead of signalling a process.
    monkeypatch.setattr(ending, "signal_pid", lambda pid, sig: pytest.fail(f"a test tried to signal pid {pid} for real"))
    # Herdr runs Sean's live agents, so a test that reaches the real herdr CLI fails instead of touching them.
    monkeypatch.setattr(herdr, "run", lambda *args: pytest.fail(f"a test ran herdr {' '.join(args)} for real"))
    # An action tool runs the CLI from the main checkout in its own process, outside this isolation, so a test runs it in process.
    monkeypatch.setattr(actions, "execute", lambda words, env, timeout=None: pytest.fail(f"a test ran coord {' '.join(words)} as a process from the main checkout"))


@pytest.fixture(autouse=True)
def no_job_outlives_its_test():
    # A job thread left running writes into every later test's bus (a test_web /state read changed under it during a Landing),
    # so a test that starts a server job, through busserver.start or jobs.start, must end it before it returns.
    yield
    deadline = time.monotonic() + 2
    while (left := [t.name for t in threading.enumerate() if t.name.startswith("job-")]) and time.monotonic() < deadline:
        time.sleep(0.01)
    if left:
        pytest.fail(f"server job threads outlived the test: {', '.join(left)}; run them bounded with jobs.start(rounds=...)")


@pytest.fixture(autouse=True)
def private_bus(tmp_path, monkeypatch):
    # Every test gets its own empty bus; nothing may reach the live one in the main checkout.
    monkeypatch.setattr(bus, "_bus", bus.Local(tmp_path / "bus" / "state.json", seed=False))
    monkeypatch.setattr(bus, "SERVER", tmp_path / "bus" / "server.json")
    monkeypatch.setattr(bus, "STATE", tmp_path / "bus" / "state.json")
    monkeypatch.setattr(bus, "DIR", tmp_path / "bus")
    # A test's own subprocesses inherit this, so they too reach only the test's bus, never the live one.
    monkeypatch.setenv("COORD_BUS_DIR", str(tmp_path / "bus"))
    # The server's start lock and its recorded place are per test too, so no test sees another's.
    from coordinator import server
    monkeypatch.setattr(server, "WEB", tmp_path / "web")
    monkeypatch.setattr(server, "START_LOCK", tmp_path / "web" / "start.lock")
    monkeypatch.setattr(server, "PLACE", tmp_path / "web" / "place.json")
    # A Unix socket path is capped near 104 bytes, longer than tmp_path, so the restart's port holder gets a short one.
    from coordinator import handoff
    short = Path(tempfile.mkdtemp(prefix="hand", dir="/tmp"))
    monkeypatch.setattr(handoff, "where", lambda: short / "h.sock")
    yield
    import shutil
    shutil.rmtree(short, ignore_errors=True)


def with_tools(agent_id, role, effort="", session="s1", mcp=True, streamed=True):
    """A Session the Guard sees as its agent's claimed current one, with the bus MCP connection on its record unless mcp is
    False, and the bus MCP stream opened under its launch token unless streamed is False."""
    from coordinator import identity, registry
    token = identity.launch(agent_id, role, effort, None if role == "overwatch" else "overwatch", mcp=mcp)["token"]
    identity.claim(agent_id, session)
    if streamed:
        bus.call("agent.streamed", auth=(token, None), token_digest=registry.digest(token))


def register(*specs):
    """Put agents on the test's bus as if launched: (id, role, effort, lead) each, claimed by a Session s-<id>."""
    from coordinator import identity
    tokens = {}
    for agent_id, role, effort, lead, *pane in specs:
        tokens[agent_id] = identity.launch(agent_id, role, effort, lead, **({"pane": pane[0]} if pane else {}))["token"]
        identity.claim(agent_id, f"s-{agent_id}")
    return tokens


def approve(agent_id, worktree, head=None):
    """The worker marked ready at head (its worktree's HEAD by default) and approved there by the system, with its commits past main,
    as its own ready_check and its lead's ready_approve would leave it; the approval."""
    from coordinator import readiness, system
    head = head or system.git(worktree, "rev-parse", "HEAD")
    readiness.mark(agent_id, head)
    return readiness.approve(agent_id, head, system.commits_of(worktree, "main", head))["approval"]


def approved_as(monkeypatch, head="abc"):
    """Every land finds an approval at head, for tests that stand in for system.land."""
    from coordinator import readiness
    monkeypatch.setattr(readiness, "approval", lambda agent: {"head": head, "commits": []})


def landed_as(monkeypatch, head="abc", commits=(), changed=(), deleted=(), pieces=(), branch="maint/x"):
    """Every land finds an approval at head and its main-changing phases (checked through pushed) stand in as having landed
    commits and changed files, so telling and retiring run for real; main's lock is taken in a sandbox, never the live checkout."""
    import tempfile
    from coordinator import committer, landings
    approved_as(monkeypatch, head)
    data = {"branch": branch, "main": "main", "before": "base", "old": head, "on_main": False, "tested": head,
            "rebase": {"rebased": False, "why": "stand-in", "approved": head, "landed_head": head, "onto": "base", "commits": []},
            "commits": list(commits), "changed": list(changed), "deleted": list(deleted), "pieces": [list(p) for p in pieces],
            "install": {}, "push": {"pushed": head[:7]}}
    for name in landings.LOCKED:
        monkeypatch.setitem(landings.PHASE, name, (lambda record, root: dict(data)) if name == "checked" else (lambda record, root: {}))
    monkeypatch.setattr(committer, "ROOT", Path(tempfile.mkdtemp()))
    return data


def inbox(agent_id):
    from coordinator import bus
    return [m["text"] for m in bus.get().call("inbox", auth=(None, None), id=agent_id, all=True)]


@pytest.fixture(autouse=True)
def web_server_up(monkeypatch):
    # The live web server holds port 8787 on Sean's Mac, so no test may read its state from the port; it is up unless a test
    # says otherwise. A test of status() itself puts back REAL_STATUS.
    from coordinator import server
    monkeypatch.setattr(server, "status", lambda: server.Status(server.UP, "a test's server is always up", pane=(server.place() or {}).get("pane")))


from coordinator import server as _server  # noqa: E402
REAL_STATUS = _server.status


@pytest.fixture(autouse=True)
def fresh_mirror(monkeypatch):
    # Tests change Herdr's fake state between reads, so the bus's mirror of it is always taken fresh.
    from coordinator import mirror
    monkeypatch.setattr(mirror, "MAX_AGE", -1)


@pytest.fixture(autouse=True)
def committer_in_process(monkeypatch):
    # A change to main runs in the test's own process, so the test's fakes (mise, Herdr, ROOT) reach it; test_committer.py runs the real child.
    from coordinator import committer
    monkeypatch.setattr(committer, "RUN", committer.in_process)


@pytest.fixture(autouse=True)
def open_stop_gate():
    # A test's web stop or restart closes the stop gate in the test's own process, which serves its bus; each test starts open.
    from coordinator import stopgate
    stopgate.reset()
    yield
    stopgate.reset()
