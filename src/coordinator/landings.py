"""One Landing record (DESIGN.md, Landing; gap 16): every Landing is one record on the bus, `landings`, id `l<N>`, holding its
worker, approved head, phase, and result, owned by the committer.

One process, the committer's own (committer.perform), runs every phase in order: checked, rebased, tested, fast-forwarded,
installed, pushed, told, retired. Each phase is idempotent and recorded on the bus before the next starts, and a record that
already ended refuses every phase, so a process that lost its Landing stops before it acts. The main lock is held from checked
through pushed only; telling and retiring run after it, in the same process.

A server that starts finds every unfinished Landing (`restarted`): one whose process still runs is left to it, and looked at
again once that process is gone; one past fast-forwarded is finished from its phase through the committer, since main already
moved; one before it ended with main untouched and is refused as `system`, so its worker keeps its ready mark and approval.

A Landing no process ever took (no pid, no phase) past ORPHAN_SECONDS is settled the same way by the worker's next landing.open,
so a land CLI that died before the committer's call never blocks that worker until a restart.

The `land` tool's run reads its step from here (`doing`) and its result is the Landing's, never a second record of progress.
"""
import os
import threading
import time
from pathlib import Path

from coordinator import bus, runs
from coordinator.bus import Refused, op
from coordinator.effort import ROOT

PHASES = ("checked", "rebased", "tested", "fast-forwarded", "installed", "pushed", "told", "retired")
# Main is held while these run, and only these.
LOCKED = PHASES[:PHASES.index("pushed") + 1]
FAST_FORWARDED = PHASES.index("fast-forwarded")
KEPT = 50
# How often a CLI whose reply was lost, or a server waiting on a Landing's process, looks again.
POLL_SECONDS = 2.0
# The roles whose worker closes once its work lands.
RETIRED_ROLES = ("maintenance", "harness")
# How long a new Landing may wait for the committer's process to take it (landing.start) before landing.open counts it orphaned:
# its CLI died between landing.open and the committer call, so nothing will ever run it.
ORPHAN_SECONDS = 60


def land(worker: str, effort, member: dict, head: str, commits: list[dict]) -> dict:
    """Land a worker's approved head through the committer: the Landing's result, or system.LandError with its kind. A reply lost
    on the way back is waited out on the record, so the caller always gets the Landing's own result."""
    from coordinator import committer, system
    record = bus.call("landing.open", worker=worker, effort=effort.token, key=effort.key, member=member, head=head, commits=commits)
    try:
        return committer.change("land", landing=record["id"])
    except bus.Unanswered:
        return wait(record["id"])
    except bus.Refused as e:
        # A refusal before the committer's process ran (main.change itself, the server down) leaves the record to end here.
        refused = system.LandError.of(str(e))
        bus.call("landing.end", id=record["id"], refused=refused.why, kind=refused.kind)
        raise refused from None


def wait(id: str) -> dict:
    """The Landing's result once it ends, riding out a bus that is restarting; system.LandError for a refusal."""
    from coordinator import system
    while True:
        try:
            record = bus.call("landing.get", id=id)
        except (OSError, bus.Busy, bus.ServerDown):
            record = None
        if record and record.get("ended"):
            if record.get("refused"):
                raise system.LandError(record["refused"], record["kind"])
            return record["result"]
        time.sleep(POLL_SECONDS)


def run(id: str, root: Path, hold) -> dict:
    """Run a Landing from its recorded phase to its end, in the committer's own process: the phases through pushed inside hold()
    (main's lock), the rest after it. Its result, recorded on the bus; system.LandError when refused, recorded too."""
    from coordinator import system
    record = bus.call("landing.start", id=id, pid=os.getpid())
    try:
        if _after(record) < len(LOCKED):
            with hold():
                record = _phases(record, root, LOCKED)
        record = _phases(record, root, PHASES)
    except system.LandError as e:
        bus.call("landing.end", id=id, refused=e.why, kind=e.kind)
        raise
    except Refused as e:
        # The record refused a phase: another process (a restarted server) settled this Landing first.
        raise system.LandError(f"{id} was settled elsewhere: {e}", "system") from None
    return bus.call("landing.end", id=id, result=result(record))["result"]


def _after(record: dict) -> int:
    """The index of the first phase not yet recorded."""
    return PHASES.index(record["phase"]) + 1 if record.get("phase") else 0


def _phases(record: dict, root: Path, names: tuple) -> dict:
    for name in names[_after(record):]:
        data = PHASE[name](record, root)
        record = bus.call("landing.phase", id=record["id"], phase=name, data=data or {})
    return record


def _checked(record: dict, root: Path) -> dict:
    """The worker's branch is fit to land (candidate.fit), main is clean, and the branch head is the approved one. Main clean is
    this phase's, inside the hold: DESIGN.md edits no Architect owns are set aside as everywhere, ones an Architect owns refused."""
    from coordinator import architect, candidate, system
    from coordinator.effort import Effort
    worktree = record["member"]["cwd"]
    branch = candidate.fit(worktree, record["member"].get("role"), root)["branch"]
    if system.git(root, "status", "--porcelain", "--", architect.DESIGN) and not architect.owned():
        page = Effort.architect()
        kept = architect.set_aside(root, str(page.dir / "set-aside"))
        page.log("design-set-aside", why="orphaned: no Architect running, and a Landing needs main clean", kept=kept)
    if files := system.git(root, "diff", "--name-only", "HEAD").splitlines():
        if files == [architect.DESIGN]:
            raise system.LandError(f"the Architect has unsaved {architect.DESIGN} edits; it saves them with `mcp__bus__architect_save`, then land again", "system")
        raise system.LandError(f"live checkout has uncommitted changes: {', '.join(files)}", "system")
    system.approved(root, worktree, branch, record["head"])
    return {"branch": branch, "main": system.git(root, "branch", "--show-current"), "before": system.git(root, "rev-parse", "HEAD"),
            "old": system.git(worktree, "rev-parse", "HEAD")}


def _rebased(record: dict, root: Path) -> dict:
    """The branch on top of main, rebased when main moved past it, with the one result shape for how it stood."""
    from coordinator import system
    d, worktree = record["data"], record["member"]["cwd"]
    branch, main, before, old = d["branch"], d["main"], d["before"], d["old"]
    commits = record["commits"]
    moved = {"rebased": False, "why": f"{branch} was already on {main}", "approved": record["head"], "landed_head": old, "onto": before,
             "commits": system.rehashed(commits, commits)}
    on_main = system.ancestor(root, branch, before)
    if not on_main:
        moved["why"] = f"{branch} was already on top of {main}"
        if not system.ancestor(root, before, branch):
            fork = system.git(worktree, "merge-base", old, before)
            system.rebase(worktree, main)
            system.clear_leftovers(worktree, old, "HEAD")
            new = system.git(worktree, "rev-parse", "HEAD")
            moved.update(rebased=True, why=f"{main} had moved past {branch}'s base {fork[:12]}", landed_head=new,
                         commits=system.rehashed(commits, system.commits_of(worktree, before, new)))
    return {"rebase": moved, "on_main": on_main}


def _tested(record: dict, root: Path) -> dict:
    """The tests pass in the worktree on the head that will land; a branch already on main has nothing to test."""
    from coordinator import checkout, system
    d, worktree = record["data"], record["member"]["cwd"]
    if d["on_main"]:
        return {"tested": None}
    checkout.run(worktree, ["mise", "trust", "-q"])
    tested = system.git(worktree, "rev-parse", "HEAD")
    tests = checkout.run(worktree, ["mise", "run", "test"])
    if tests.returncode != 0:
        raise system.LandError("tests failed:\n" + "\n".join((tests.stdout + tests.stderr).splitlines()[-15:]), "worker")
    # Only the commit the tests ran on lands: one the worker added meanwhile was neither tested nor approved.
    if (now := system.git(worktree, "rev-parse", "HEAD")) != tested:
        raise system.LandError(f"{d['branch']} moved from {tested[:12]} to {now[:12]} while its tests ran; the Maintainer reviews it and names the new head", "worker")
    return {"tested": tested}


def _fast_forwarded(record: dict, root: Path) -> dict:
    """Main at the tested head (already there counts), and what moved: commits, changed and deleted files, Plan pieces."""
    from coordinator import system
    d = record["data"]
    if d["tested"] and not system.ancestor(root, d["tested"], "HEAD"):
        system.git(root, "merge", "--ff-only", "-q", d["tested"])
    base = d["before"]
    return {"commits": system.git(root, "log", "--oneline", f"{base}..HEAD").splitlines(),
            "changed": system.git(root, "diff", "--name-only", f"{base}..HEAD").splitlines(),
            "deleted": system.git(root, "diff", "--name-only", "--diff-filter=D", f"{base}..HEAD").splitlines(),
            "pieces": system.landed_pieces(root, base)}


def _installed(record: dict, root: Path) -> dict:
    from coordinator import system
    return {"install": system.run_install(root)}


def _pushed(record: dict, root: Path) -> dict:
    from coordinator import system
    return {"push": system.push(root, record["data"]["main"])}


def _told(record: dict, root: Path) -> dict:
    # One bus op, so telling is all or nothing and never sent twice (landing.tell).
    return bus.call("landing.tell", id=record["id"])


def _retired(record: dict, root: Path) -> dict:
    """A Maintenance or Harness Agent closes once its work is on main; one already retired is left as it is."""
    from coordinator import cli
    from coordinator.effort import Effort
    member = record["member"]
    if member.get("role") not in RETIRED_ROLES:
        return {}
    agent = bus.call("agent.get", id=record["worker"]) or {}
    if agent.get("lifecycle") == "retired" and record["worker"] not in Effort.current(record["effort"]).roster:
        return {"retired": {"already": True}}
    return {"retired": cli.retire(Effort.current(record["effort"]), record["worker"], {**member, "mode": f"worktree:{record['data']['branch']}"})}


PHASE = {"checked": _checked, "rebased": _rebased, "tested": _tested, "fast-forwarded": _fast_forwarded, "installed": _installed,
         "pushed": _pushed, "told": _told, "retired": _retired}


def result(record: dict) -> dict:
    """A finished Landing's result, one shape however it stood."""
    d = record["data"]
    out = {"landing": record["id"], "landed": d["branch"], "into": d["main"], "from": d["before"], "commits": d["commits"],
           "rebase": d["rebase"], "changed": d["changed"], "deleted": d["deleted"], "install": d["install"], **d["push"]}
    out.update({k: d[k] for k in ("work", "told", "retired") if k in d})
    return out


def branch(id: str) -> str:
    """The branch a Landing lands, as main's lock names its holder; its worker's name once the worktree is gone."""
    from coordinator import system
    record = bus.call("landing.get", id=id) or {"worker": id, "member": {}}
    try:
        return record["data"].get("branch") or system.git(record["member"]["cwd"], "branch", "--show-current")
    except (KeyError, system.LandError):
        return record["worker"]


def doing(key: str, state: dict | None = None) -> str:
    """A land run's step: its Landing's phase and since when (runs.DOING)."""
    worker = key.removeprefix("agent=")
    found = [r for r in (state or {}).get("landings", [])] if state is not None else (bus.call("landing.list", worker=worker) or [])
    mine = [r for r in found if r["worker"] == worker]
    if not mine:
        return "no Landing opened yet"
    return describe(mine[-1])


def describe(record: dict) -> str:
    if record.get("ended"):
        return f"{record['id']} ended (since {record['ended']})"
    done = record.get("phase")
    nxt = PHASES[_after(record)] if _after(record) < len(PHASES) else None
    now = f"{done}, next {nxt}" if done else "waiting on the main lock, next checked"
    return f"{record['id']} {now} (since {record['at']})"


def restarted() -> None:
    """At web server start: settle every Landing a stopped server left unfinished (see the module's docstring)."""
    for record in bus.call("landing.unfinished") or []:
        threading.Thread(target=_settle, args=(record["id"],), daemon=True, name=f"landing-{record['id']}").start()


def _settle(id: str) -> None:
    from coordinator import committer
    while True:
        record = bus.call("landing.get", id=id)
        if not record or record.get("ended"):
            return
        if not runs._alive(record.get("pid")):
            break
        time.sleep(POLL_SECONDS)
    if past_fast_forward(record):
        try:
            committer.finish(id)
        except bus.Refused:
            pass  # recorded on the Landing by its own process
        return
    bus.call("landing.end", id=id, kind="system",
             refused="its process ended before it fast-forwarded main (the web server stopped or the machine restarted), so main is "
                     "untouched; land it again")


def past_fast_forward(record: dict) -> bool:
    """Whether main already moved for this Landing: its fast-forward recorded, or done just before the process died."""
    from coordinator import system
    if _after(record) > FAST_FORWARDED:
        return True
    tested = (record.get("data") or {}).get("tested")
    if record.get("phase") == "tested" and tested and system.ancestor(ROOT, tested, "HEAD"):
        bus.call("landing.phase", id=record["id"], phase="fast-forwarded", data=_fast_forwarded(record, ROOT))
        return True
    return False


def _stamp() -> str:
    from coordinator.effort import now
    return now()


def _system_only(caller) -> None:
    if caller and caller["role"] != "overwatch":
        raise Refused("only the Overwatcher's land and the committer keep a Landing")


def _find(state: dict, id: str) -> dict:
    if not (record := next((r for r in state.get("landings", []) if r["id"] == id), None)):
        raise Refused(f"no Landing {id} on the bus")
    return record


@op("landing.open")
def _open(state, caller, worker, effort, key, member, head, commits):
    """A new Landing for worker at its approved head; refused while one for it is unfinished, so it is never landed twice."""
    _system_only(caller)
    landings = state.setdefault("landings", [])
    if same := next((r for r in landings if r["worker"] == worker and not r.get("ended")), None):
        if _orphaned(same):
            _end(state, caller, same["id"], kind="system",
                 refused=f"no process took it within {ORPHAN_SECONDS} seconds of opening (its land CLI died before the committer's "
                         "call), so main is untouched; landed again as the next Landing")
            return _open(state, caller, worker, effort, key, member, head, commits)
        raise Refused(f"{worker} is already landing as {same['id']} ({describe(same)})")
    n = state["landing_ids"] = state.get("landing_ids", 0) + 1
    record = {"id": f"l{n}", "worker": worker, "effort": effort, "key": key, "member": member, "head": head, "commits": commits,
              "phase": None, "at": _stamp(), "data": {}, "pid": None}
    landings.append(record)
    while len(landings) > KEPT and landings[0].get("ended"):
        landings.pop(0)
    return record


def _orphaned(record: dict) -> bool:
    """A Landing no committer's process ever took, opened over ORPHAN_SECONDS ago."""
    from datetime import datetime, timezone
    if record.get("pid") or record.get("phase"):
        return False
    return (datetime.now(timezone.utc) - datetime.fromisoformat(record["at"])).total_seconds() > ORPHAN_SECONDS


@op("landing.start")
def _start(state, caller, id, pid):
    """The committer's process takes the Landing: its pid, so a server that starts while it runs leaves it be."""
    _system_only(caller)
    record = _find(state, id)
    if record.get("ended"):
        raise Refused(f"{id} already ended")
    record["pid"] = pid
    return record


@op("landing.phase")
def _phase(state, caller, id, phase, data):
    """A phase done, with what it found; refused once the Landing ended or out of order, so a process that lost it stops."""
    _system_only(caller)
    record = _find(state, id)
    if record.get("ended"):
        raise Refused(f"{id} already ended")
    if PHASES.index(phase) != _after(record):
        raise Refused(f"{id} is at {record.get('phase') or 'its start'}; {phase} is not its next phase")
    record["data"].update(data)
    record.update(phase=phase, at=_stamp())
    return record


@op("landing.tell")
def _tell(state, caller, id):
    """The told phase as one op: the files change routed (never to the worker, which retires next), its Work Queue item landed,
    each Plan piece logged on its Maintenance Effort with any Hold cleared, and the landed entry in its Effort's Journal."""
    _system_only(caller)
    from coordinator import routing, workqueue
    record = _find(state, id)
    d = record["data"]
    told = {"work": workqueue._landed(state, None, worker=record["worker"], commits=d["commits"])["landed"]}
    if d["changed"]:
        told["told"] = routing._publish(state, None, type="files", files=d["changed"], commits=d["commits"], deleted=d["deleted"],
                                        skip=[record["worker"]])["to"]
    for slug, piece, sha in d["pieces"]:
        # Only a Plan routed to the Maintainer has a Maintenance Effort; a land never makes one (pages.py).
        if not (page := state.get("maintenance", {}).get(slug)):
            continue
        _log(page, "landed", piece=piece, commit=sha)
        if page.get("settings", {}).get("hold"):
            page["settings"]["hold"] = None
            _log(page, "hold-cleared", reason=f"piece {piece} landed")
    if (page := bus.node(state, record["key"])) is not None:
        _log(page, "landed", agent=record["worker"], **result({**record, "data": {**d, **told}}))
    return told


def _log(page: dict, event: str, **data) -> None:
    page.setdefault("journal", []).append({"at": _stamp(), "event": event, **data})


@op("landing.end")
def _end(state, caller, id, result=None, refused=None, kind=None):
    """A Landing's one end: its result, or its refusal and kind. A refusal of kind worker lifts the worker's ready mark and its
    approval, telling it why; busy, system, and unknown keep both for the retry. None when it already ended."""
    _system_only(caller)
    record = _find(state, id)
    if record.get("ended"):
        return None
    record.update(ended=_stamp(), **({"result": result} if refused is None else {"refused": refused, "kind": kind}))
    if refused is not None and kind == "worker":
        from coordinator import readiness
        from coordinator.system import LandError
        readiness._unready(state, None, id=record["worker"], why=f"the land was refused: {LandError(refused, kind)}")
    return record


@op("landing.get", writes=False)
def _get(state, caller, id):
    return next((r for r in state.get("landings", []) if r["id"] == id), None)


@op("landing.list", writes=False)
def _list(state, caller, worker=None):
    return [r for r in state.get("landings", []) if worker is None or r["worker"] == worker]


@op("landing.unfinished", writes=False)
def _unfinished(state, caller):
    return [r for r in state.get("landings", []) if not r.get("ended")]


runs.DOING["land"] = doing
