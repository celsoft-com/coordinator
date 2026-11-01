"""Long tool calls: every bus MCP tool the web server runs outside the bus lock answers within Claude Code's limit.

Claude Code cuts an HTTP MCP tool call off at 60 seconds ("The operation timed out"), though the tool runs on: a land
with its test run takes minutes, and its caller never saw the result (FAILURES.md, 2026-11-01). So each such call runs
in a thread of its own: a call that finishes within ANSWER_SECONDS answers as it always did; one still running then,
or one in DETACHED (land) at once, answers with its run id `r<N>`, and its result (done, or refused with why) comes to
the caller as a `run` message in its Inbox and, for an Effort's tool, in that Effort's Journal. The same call (by
KEYS) while one runs is refused naming it, so a land is never started twice.

A detached run is never silent: still going after STILL_SECONDS, and every STILL_EVERY after, it tells its caller how
long it has run and its step, which comes from the work's own record (DOING: a land's is its Landing's phase, landings.py),
never a second record of progress. Past HARD_SECONDS it is marked overdue and raised as a Failure to its caller
naming that step, but never killed: a land stopped midway could leave main half landed, so its result still comes if it
finishes, and the same call stays refused while it runs.

A run's command outlives the server that started it (FAILURES.md, 2026-11-01, r28): `process` starts it in a session of
its own with its output and exit code in files, and its pid on the run. A server that starts while a run
is still marked running keeps it when its process lives or its result is already written, and gives the result when it
comes; only a run whose process is gone with no result is lost. A run ends once: whichever server answers first gives
the result, and any later answer is dropped.
"""
import json
import os
import signal
import subprocess
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path

from coordinator import bus, stopgate
from coordinator.bus import Refused, op

# Under Claude Code's 60-second cut, with room for the reply to travel.
ANSWER_SECONDS = 40
# Tools that always outlast the cut, so they answer with their run id at once.
DETACHED = {"land"}
# What makes two calls the same call; every argument for a tool not named.
KEYS = {"land": ("agent",)}
KEPT = 50
# run.list's default answer: the newest RECENT runs, each only these fields, each cut to SUMMARY_CHARS.
RECENT = 20
SUMMARY = ("id", "tool", "key", "to", "state", "step", "age")
SUMMARY_CHARS = 160
RESULT_CHARS = 1500
# The first word that a detached run is still going, then one every STILL_EVERY; past HARD_SECONDS, longer than any land
# should take (its tests take a minute or two), it is overdue.
STILL_SECONDS = 120
STILL_EVERY = 300
HARD_SECONDS = 1200
# Where a run's command writes its output and exit code.
STEPS = bus.MAIN / "tmp" / "runs"
# tool -> fn(key, state=None) giving a run's step from the work's own record; state is the bus state when asked under its lock.
DOING: dict = {}
LIVE = ("running", "overdue")
# How often a server that adopted a run looks for its process's end.
POLL_SECONDS = 1.0
# Runs the command and writes its exit code beside its output, so a server that did not start it can still read how it ended.
WRAP = '"$@"; c=$?; echo $c > "$0.part" && mv "$0.part" "$0"; exit $c'
FILES = ("out", "err", "code")


class Run:
    def __init__(self, tool: str, key: str, caller: str, effort: str | None, base: Path | None = None) -> None:
        self.tool, self.key, self.caller, self.effort = tool, key, caller, effort
        self.id: str | None = None
        self.pid: int | None = None
        self.done = threading.Event()
        self.value = self.error = None
        self.began = time.monotonic()
        # Its command's output and exit code: base.out, .err, .code.
        self.base = base or STEPS / uuid.uuid4().hex
        self.gate: int | None = None

    def file(self, kind: str) -> Path:
        return self.base.with_name(f"{self.base.name}.{kind}")

    def label(self) -> str:
        return f"{self.tool} {self.key}".strip()

    def status(self) -> str:
        return f"{self.id or 'starting'}, {self.doing()}"

    def doing(self, state: dict | None = None) -> str:
        """Its step, from the work's own record (DOING); state is the bus state when asked under its lock."""
        if fn := DOING.get(self.tool):
            try:
                return fn(self.key, state)
            except (OSError, bus.Refused):
                return "its step could not be read"
        return "it reports no step"


_lock = threading.Lock()
_running: dict[tuple[str, str], Run] = {}
_local = threading.local()


def process(argv: list[str], cwd, env: dict, timeout: float | None = None) -> subprocess.CompletedProcess:
    """Run a command to its end, as subprocess.run with captured text output would. Inside a run it runs in a session of its
    own with its output and exit code in the run's files and its pid on the run, so it outlives a server restart and the
    next server can still give its result; on a timeout its whole session is killed and TimeoutExpired raised."""
    run = getattr(_local, "run", None)
    if run is None:
        return subprocess.run(argv, cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout)
    STEPS.mkdir(parents=True, exist_ok=True)
    with open(run.file("out"), "w") as out, open(run.file("err"), "w") as err:
        child = subprocess.Popen(["/bin/sh", "-c", WRAP, str(run.file("code")), *argv], cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                                 stdout=out, stderr=err, start_new_session=True)
    _started(run, child.pid)
    try:
        child.wait(timeout)
    except subprocess.TimeoutExpired:
        os.killpg(child.pid, signal.SIGKILL)
        child.wait()
        raise
    return _collect(run) or subprocess.CompletedProcess(argv, child.returncode, *_output(run))


def result(done: subprocess.CompletedProcess, failed: str):
    """A finished command's answer: its output, parsed when it is JSON; Refused with what it said when it failed."""
    if done.returncode:
        raise Refused((done.stderr or done.stdout).strip() or failed)
    out = done.stdout.strip()
    try:
        return json.loads(out)
    except ValueError:
        return out


def _started(run: Run, pid: int) -> None:
    with _lock:
        run.pid = pid
        detached = run.id
    if detached:
        bus.call("run.pid", id=detached, pid=pid)


def _output(run: Run) -> tuple[str, str]:
    def read(kind):
        try:
            return run.file(kind).read_text()
        except OSError:
            return ""
    return read("out"), read("err")


def _collect(run: Run) -> subprocess.CompletedProcess | None:
    """How the run's command ended, from its files; None until it has ended."""
    try:
        code = int(run.file("code").read_text().strip())
    except (OSError, ValueError):
        return None
    return subprocess.CompletedProcess([], code, *_output(run))


def _alive(pid: int | None) -> bool:
    if not pid:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def outlived(run: dict) -> bool:
    """Whether a run a stopped server left behind can still answer: its command's process lives, or it already wrote its result."""
    if run.get("files") and Run("", "", "", None, Path(run["files"])).file("code").exists():
        return True
    return _alive(run.get("pid"))


def key(tool: str, arguments: dict) -> str:
    names = KEYS.get(tool)
    picked = {n: arguments.get(n) for n in names} if names else arguments
    return " ".join(f"{n}={v}" for n, v in sorted(picked.items()) if v not in (None, "", [], False))


def call(tool: str, caller: dict | None, fn, arguments: dict, effort: str | None = None):
    """Run fn(caller, **arguments): its value when it finishes within ANSWER_SECONDS (or the error it raised), else
    {"run": "r<N>", ...} saying the result comes to the caller's Inbox. effort is the Effort token whose Journal records a detached run."""
    run = Run(tool, key(tool, arguments), (caller or {}).get("id") or "system", effort)
    with _lock:
        if same := _running.get((tool, run.key)):
            raise Refused(f"{same.label()} is already running" + (f" as {same.id}; its result comes to {same.caller}'s inbox" if same.id
                                                                   else "; its answer is due within a minute"))
        if tool in DETACHED:
            # A web restart or stop waits for it (stopgate): stopping the server midway would lose its reply (r41).
            run.gate = stopgate.enter(f"the run {run.label()}", run.status)
        _running[(tool, run.key)] = run
    threading.Thread(target=_work, args=(run, fn, caller, arguments), daemon=True, name=f"run-{tool}").start()
    run.done.wait(0 if tool in DETACHED else ANSWER_SECONDS)
    with _lock:
        if run.done.is_set():
            if run.error:
                raise run.error
            return run.value
        _detach(run)
    return {"run": run.id, "tool": tool, "running": True,
            "result": f"comes to {run.caller}'s inbox as a run message naming {run.id}" + (f", and to the Journal of {run.effort or 'the Overwatcher'}" if run.effort is not None else "")}


def _work(run: Run, fn, caller, arguments) -> None:
    _local.run = run
    try:
        run.value = fn(caller, **arguments)
    except BaseException as e:  # noqa: BLE001  a SystemExit (Refused) is the answer too
        run.error = e
    _end(run)


def _end(run: Run) -> None:
    with _lock:
        detached = run.id is not None
        if not detached:
            _over(run)
    if not detached:
        for kind in FILES:
            run.file(kind).unlink(missing_ok=True)
        return
    # A detached run stays running, so the same call stays refused, until its result is given and its files are gone.
    try:
        _finish(run)
    finally:
        # Only once its result is on the bus: until then a server that adopted the run may still be reading it.
        for kind in FILES:
            run.file(kind).unlink(missing_ok=True)
        with _lock:
            _over(run)


def _over(run: Run) -> None:
    _running.pop((run.tool, run.key), None)
    if run.gate is not None:
        stopgate.leave(run.gate)
    run.done.set()


def _detach(run: Run) -> None:
    # Called under _lock, so the worker sees the id the moment it finishes, and process sees it before it records a pid.
    run.id = bus.call("run.detach", tool=run.tool, key=run.key, to=run.caller, effort=run.effort, pid=run.pid, files=str(run.base))["id"]
    _journal(run.effort, f"{run.tool}-started", run=run.id, key=run.key)
    threading.Thread(target=_watch, args=(run,), daemon=True, name=f"run-watch-{run.id}").start()


def _watch(run: Run) -> None:
    due = STILL_SECONDS
    while not run.done.wait(max(0.0, min(due, HARD_SECONDS) - (time.monotonic() - run.began))):
        minutes = round((time.monotonic() - run.began) / 60)
        try:
            if time.monotonic() - run.began >= HARD_SECONDS:
                if bus.call("run.overdue", id=run.id, minutes=minutes, doing=run.doing()):
                    _journal(run.effort, f"{run.tool}-overdue", run=run.id, key=run.key, doing=run.doing())
                return
            bus.call("run.still", id=run.id, minutes=minutes, doing=run.doing())
        except (Exception, bus.Refused):  # noqa: BLE001  a word lost to a bus restart is told again next time
            pass
        due += STILL_EVERY


def _finish(run: Run) -> None:
    outcome = "refused" if run.error else "done"
    text = message(run.error) if run.error else json.dumps(run.value, ensure_ascii=False, default=str)
    # None when another server already gave this run's result: one run, one result.
    if bus.call("run.end", id=run.id, outcome=outcome, text=text):
        _journal(run.effort, f"{run.tool}-{outcome}", run=run.id, key=run.key, **({"why": text} if run.error else {}))


def message(error: BaseException) -> str:
    # The same words the MCP reply would have carried (busserver.call_tool).
    if isinstance(error, SystemExit):
        return str(error)
    if isinstance(error, TypeError):
        return f"bad arguments: {error}"
    return f"{type(error).__name__}: {error}"


def _journal(token: str | None, event: str, **data) -> None:
    if token is None:
        return
    from coordinator.effort import Effort
    try:
        Effort.current(token).log(event, **data)
    except SystemExit:
        pass


def restarted() -> None:
    """At web server start: a run still marked running belonged to a server that is gone. One whose command still runs, or
    already wrote its result, is adopted here and its result given when it comes; any other is lost, and its caller told."""
    found = bus.call("run.restarted") or {}
    for run in found.get("lost", []):
        _journal(run.get("effort"), f"{run['tool']}-lost", run=run["id"], key=run["key"])
    for run in found.get("kept", []):
        adopt(run)


def adopt(record: dict) -> None:
    """Give the result of a run a stopped server started, once its command ends, telling its caller it is still going meanwhile."""
    run = Run(record["tool"], record["key"], record["to"], record.get("effort"), Path(record["files"]) if record.get("files") else None)
    run.id, run.pid = record["id"], record.get("pid")
    run.began = time.monotonic() - (time.time() - datetime.fromisoformat(record["at"]).timestamp())
    with _lock:
        if run.tool in DETACHED:
            run.gate = stopgate.enter(f"the run {run.label()}", run.status)
        _running[(run.tool, run.key)] = run
    threading.Thread(target=_await, args=(run,), daemon=True, name=f"run-await-{run.id}").start()
    threading.Thread(target=_watch, args=(run,), daemon=True, name=f"run-watch-{run.id}").start()


def _await(run: Run) -> None:
    while not run.file("code").exists() and _alive(run.pid):
        time.sleep(POLL_SECONDS)
    if (done := _collect(run)) is None:
        run.error = Refused("its process ended without leaving its result (killed, or the machine restarted); it may have partly run, "
                            "so check what it changed (the Journal, worker_diff) before running it again")
    else:
        try:
            run.value = result(done, f"{run.tool} failed")
        except Refused as e:
            run.error = e
    _end(run)


def wait(seconds: float) -> None:
    """Tests: until no run is in flight, or seconds pass."""
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        with _lock:
            if not _running:
                return
        time.sleep(0.01)


def _system_only(caller) -> None:
    if caller:
        raise Refused("only the web server records a run")


def _stamp() -> str:
    from coordinator.effort import now
    return now()


def _tell(state: dict, run: dict, text: str) -> None:
    from coordinator import routing
    if run["to"] in state.get("agents", {}):
        routing.deliver(state, run["to"], {"from": "bus", "type": "run", "run": run["id"], "text": text})


@op("run.detach")
def _run_detach(state, caller, tool, key, to, effort=None, pid=None, files=None):
    _system_only(caller)
    n = state["run_ids"] = state.get("run_ids", 0) + 1
    run = {"id": f"r{n}", "tool": tool, "key": key, "to": to, "effort": effort, "state": "running", "at": _stamp(), "pid": pid, "files": files}
    runs = state.setdefault("runs", [])
    runs.append(run)
    # Finished runs beyond the newest KEPT go; running ones always stay.
    while len(runs) > KEPT and runs[0]["state"] not in LIVE:
        runs.pop(0)
    return run


@op("run.pid")
def _run_pid(state, caller, id, pid):
    """The process running a detached run's command, so a server that starts while it runs can tell it is still going."""
    _system_only(caller)
    if (run := _find(state, id)) and run["state"] in LIVE:
        run["pid"] = pid
    return run


@op("run.end")
def _run_end(state, caller, id, outcome, text):
    """A run's one result; None, telling no one, when it already has one (another server gave it, or it was lost)."""
    _system_only(caller)
    run = _find(state, id)
    if not run or run["state"] not in LIVE:
        return None
    short = text if len(text) <= RESULT_CHARS else text[:RESULT_CHARS] + " ..."
    late = f" (after it was marked overdue as {run['failure']}, which you may now close)" if run["state"] == "overdue" else ""
    run.update(state=outcome, ended=_stamp(), result=short)
    _tell(state, run, f"{id} {run['tool']} {run['key']}: {outcome}{late}: {short}")
    return run


def _find(state: dict, id: str) -> dict | None:
    return next((r for r in state.get("runs", []) if r["id"] == id), None)


@op("run.still")
def _run_still(state, caller, id, minutes, doing):
    _system_only(caller)
    run = _find(state, id)
    if not run or run["state"] != "running":
        return None
    run.update(doing=doing, still=_stamp())
    _tell(state, run, f"{id} {run['tool']} {run['key']}: still running after {minutes} minutes: {doing}")
    return run


@op("run.overdue")
def _run_overdue(state, caller, id, minutes, doing):
    """A run past HARD_SECONDS: marked overdue and raised as a Failure to its caller (the Overwatcher for the system's own)."""
    _system_only(caller)
    run = _find(state, id)
    if not run or run["state"] != "running":
        return None
    from coordinator import failures
    to = run["to"] if run["to"] in state.get("agents", {}) else None
    failure = failures.raise_failure(
        state, run["to"], "run-overdue",
        f"{id} {run['tool']} {run['key']} has run {minutes} minutes, longer than any {run['tool']} should take; its last step: {doing}. "
        "It is not killed, since stopping it midway could leave its work half done: if it finishes, its result still comes as a run "
        "message, and the same call stays refused while it runs. Check where it is stuck (screen, worker_diff, the Journal).", to=to)
    run.update(state="overdue", doing=doing, failure=failure["id"])
    return run


@op("run.restarted")
def _run_restarted(state, caller):
    """At server start: each run still marked running is kept when it outlived the last server, else lost and its caller told."""
    _system_only(caller)
    lost, kept = [], []
    for run in state.get("runs", []):
        if run["state"] in LIVE and outlived(run):
            kept.append(dict(run))
        elif run["state"] in LIVE:
            run.update(state="lost", ended=_stamp())
            _tell(state, run, f"{run['id']} {run['tool']} {run['key']}: lost: the web server restarted while it ran, so its result "
                              "never came; it may have finished or partly run, so check what it changed (the Journal, worker_diff) before running it again")
            lost.append(run)
    return {"lost": lost, "kept": kept}


@op("run.list", writes=False)
def _run_list(state, caller, live=False, id=None):
    """The runs a caller may see, the Overwatcher and the system all, any other agent its own: by default each as a SUMMARY
    (id, tool, key, caller, state, step, age, its fields cut to SUMMARY_CHARS), newest first, at most RECENT of them, only those
    still running or overdue with live; with id, that one run's full record. A full list once answered 67 KB, too big for a
    Session to read (FAILURES.md, 2026-11-01)."""
    mine = None if not caller or caller["role"] == "overwatch" else caller["id"]
    # Never _lock here: _detach holds it while it calls the bus, so taking it under the bus lock could deadlock.
    steps = {run.id: run.doing(state) for run in tuple(_running.values()) if run.id}
    now = time.time()

    def full(run):
        return {**run, "step": steps.get(run["id"]) or run.get("doing"), "age": round(now - datetime.fromisoformat(run["at"]).timestamp())}

    seen = [run for run in state.get("runs", []) if mine is None or run["to"] == mine]
    if id is not None:
        if not (run := next((r for r in seen if r["id"] == id), None)):
            raise Refused(f"no run {id} of yours is kept" if mine else f"no run {id} is kept")
        return full(run)
    picked = [run for run in reversed(seen) if not live or run["state"] in LIVE][:RECENT]
    return [{k: _cut(v) for k, v in full(run).items() if k in SUMMARY} for run in picked]


def _cut(value):
    return value[:SUMMARY_CHARS] + " ..." if isinstance(value, str) and len(value) > SUMMARY_CHARS else value
