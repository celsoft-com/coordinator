"""Long tool calls: every bus MCP tool the web server runs outside the bus lock answers within Claude Code's limit.

Claude Code cuts an HTTP MCP tool call off at 60 seconds ("The operation timed out"), though the tool runs on: a land
with its test run takes minutes, and its caller never saw the result (FAILURES.md, 2026-11-01). So each such call runs
in a thread of its own: a call that finishes within ANSWER_SECONDS answers as it always did; one still running then,
or one in DETACHED (land) at once, answers with its run id `r<N>`, and its result (done, or refused with why) comes to
the caller as a `run` message in its Inbox and, for an Effort's tool, in that Effort's Journal. The same call (by
KEYS) while one runs is refused naming it, so a land is never started twice.

A detached run is never silent: still going after STILL_SECONDS, and every STILL_EVERY after, it tells its caller how
long it has run and its last step, which the command itself reports with `step` (a land: waiting on the main lock,
rebasing, testing, installing, pushing). Past HARD_SECONDS it is marked overdue and raised as a Failure to its caller
naming that step, but never killed: a land stopped midway could leave main half landed, so its result still comes if it
finishes, and the same call stays refused while it runs.
"""
import json
import os
import threading
import time
import uuid

from coordinator import bus
from coordinator.bus import Refused, op

# Under Claude Code's 60-second cut, with room for the reply to travel.
ANSWER_SECONDS = 40
# Tools that always outlast the cut, so they answer with their run id at once.
DETACHED = {"land"}
# What makes two calls the same call; every argument for a tool not named.
KEYS = {"land": ("agent",)}
KEPT = 50
RESULT_CHARS = 1500
# The first word that a detached run is still going, then one every STILL_EVERY; past HARD_SECONDS, longer than any land
# should take (its tests take a minute or two), it is overdue.
STILL_SECONDS = 120
STILL_EVERY = 300
HARD_SECONDS = 1200
# Where a run's command writes its steps; its path reaches the command's process as STEP_ENV.
STEPS = bus.MAIN / "tmp" / "runs"
STEP_ENV = "COORD_RUN_STEPS"
LIVE = ("running", "overdue")


class Run:
    def __init__(self, tool: str, key: str, caller: str, effort: str | None) -> None:
        self.tool, self.key, self.caller, self.effort = tool, key, caller, effort
        self.id: str | None = None
        self.done = threading.Event()
        self.value = self.error = None
        self.began = time.monotonic()
        self.steps = STEPS / f"{uuid.uuid4().hex}.jsonl"

    def label(self) -> str:
        return f"{self.tool} {self.key}".strip()

    def doing(self) -> str:
        """Its last step and since when, as the command reported it."""
        try:
            last = json.loads(self.steps.read_text().splitlines()[-1])
        except (OSError, ValueError, IndexError):
            return "it has reported no step"
        return f"{last['step']} (since {last['at']})"


_lock = threading.Lock()
_running: dict[tuple[str, str], Run] = {}
_local = threading.local()


def env() -> dict:
    """The environment a command run for the current run needs to report its steps; empty outside a run."""
    run = getattr(_local, "run", None)
    if run is None:
        return {}
    STEPS.mkdir(parents=True, exist_ok=True)
    return {STEP_ENV: str(run.steps)}


def step(text: str) -> None:
    """In a command a run started: what it is doing now, for the run's still-running word and its Failure if overdue."""
    if path := os.environ.get(STEP_ENV):
        try:
            with open(path, "a") as f:
                f.write(json.dumps({"at": _stamp(), "step": text}) + "\n")
        except OSError:
            pass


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
    run.steps.unlink(missing_ok=True)
    with _lock:
        _running.pop((run.tool, run.key), None)
        run.done.set()
        detached = run.id is not None
    if detached:
        _finish(run)


def _detach(run: Run) -> None:
    # Called under _lock, so the worker sees the id the moment it finishes.
    run.id = bus.call("run.detach", tool=run.tool, key=run.key, to=run.caller, effort=run.effort)["id"]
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
    bus.call("run.end", id=run.id, outcome=outcome, text=text)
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
    """At web server start: a run still marked running belonged to a server that is gone, so its result never comes; each caller is told."""
    for run in bus.call("run.restarted") or []:
        _journal(run.get("effort"), f"{run['tool']}-lost", run=run["id"], key=run["key"])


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
def _run_detach(state, caller, tool, key, to, effort=None):
    _system_only(caller)
    n = state["run_ids"] = state.get("run_ids", 0) + 1
    run = {"id": f"r{n}", "tool": tool, "key": key, "to": to, "effort": effort, "state": "running", "at": _stamp()}
    runs = state.setdefault("runs", [])
    runs.append(run)
    # Finished runs beyond the newest KEPT go; running ones always stay.
    while len(runs) > KEPT and runs[0]["state"] not in LIVE:
        runs.pop(0)
    return run


@op("run.end")
def _run_end(state, caller, id, outcome, text):
    _system_only(caller)
    run = _find(state, id)
    if not run:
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
    _system_only(caller)
    lost = []
    for run in state.get("runs", []):
        if run["state"] in LIVE:
            run.update(state="lost", ended=_stamp())
            _tell(state, run, f"{run['id']} {run['tool']} {run['key']}: lost: the web server restarted while it ran, so its result "
                              "never came; it may have finished or partly run, so check what it changed (the Journal, worker_diff) before running it again")
            lost.append(run)
    return lost


@op("run.list", writes=False)
def _run_list(state, caller, live=False):
    """Every run kept (only those still running or overdue with live), newest last: the Overwatcher and the system see all,
    any other agent its own. Each carries its step (live from this server while it runs) and its age in seconds."""
    from datetime import datetime
    mine = None if not caller or caller["role"] == "overwatch" else caller["id"]
    # Never _lock here: _detach holds it while it calls the bus, so taking it under the bus lock could deadlock.
    steps = {run.id: run.doing() for run in tuple(_running.values()) if run.id}
    now = time.time()
    return [{**run, "step": steps.get(run["id"]) or run.get("doing"), "age": round(now - datetime.fromisoformat(run["at"]).timestamp())}
            for run in state.get("runs", []) if (mine is None or run["to"] == mine) and (not live or run["state"] in LIVE)]
