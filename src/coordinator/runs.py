"""Long tool calls: every bus MCP tool the web server runs outside the bus lock answers within Claude Code's limit.

Claude Code cuts an HTTP MCP tool call off at 60 seconds ("The operation timed out"), though the tool runs on: a land
with its test run takes minutes, and its caller never saw the result (FAILURES.md, 2026-11-01). So each such call runs
in a thread of its own: a call that finishes within ANSWER_SECONDS answers as it always did; one still running then,
or one in DETACHED (land) at once, answers with its run id `r<N>`, and its result (done, or refused with why) comes to
the caller as a `run` message in its Inbox and, for an Effort's tool, in that Effort's Journal. The same call (by
KEYS) while one runs is refused naming it, so a land is never started twice.
"""
import json
import threading
import time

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


class Run:
    def __init__(self, tool: str, key: str, caller: str, effort: str | None) -> None:
        self.tool, self.key, self.caller, self.effort = tool, key, caller, effort
        self.id: str | None = None
        self.done = threading.Event()
        self.value = self.error = None

    def label(self) -> str:
        return f"{self.tool} {self.key}".strip()


_lock = threading.Lock()
_running: dict[tuple[str, str], Run] = {}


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
    try:
        run.value = fn(caller, **arguments)
    except BaseException as e:  # noqa: BLE001  a SystemExit (Refused) is the answer too
        run.error = e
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
    while len(runs) > KEPT and runs[0]["state"] != "running":
        runs.pop(0)
    return run


@op("run.end")
def _run_end(state, caller, id, outcome, text):
    _system_only(caller)
    run = next((r for r in state.get("runs", []) if r["id"] == id), None)
    if not run:
        return None
    short = text if len(text) <= RESULT_CHARS else text[:RESULT_CHARS] + " ..."
    run.update(state=outcome, ended=_stamp(), result=short)
    _tell(state, run, f"{id} {run['tool']} {run['key']}: {outcome}: {short}")
    return run


@op("run.restarted")
def _run_restarted(state, caller):
    _system_only(caller)
    lost = []
    for run in state.get("runs", []):
        if run["state"] == "running":
            run.update(state="lost", ended=_stamp())
            _tell(state, run, f"{run['id']} {run['tool']} {run['key']}: lost: the web server restarted while it ran, so its result "
                              "never came; it may have finished or partly run, so check what it changed (the Journal, worker_diff) before running it again")
            lost.append(run)
    return lost


@op("run.list", writes=False)
def _run_list(state, caller):
    return state.get("runs", [])
