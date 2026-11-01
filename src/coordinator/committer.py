"""The one committer (DESIGN.md gap 13): every change to the live main checkout runs through the server op `main.change`, one
at a time, in the web server; no other code path moves main.

A change is one of CHANGES: a Landing, an architect save, setting unsaved DESIGN.md edits aside, or Sean's role save. The op runs it in a process
of its own (`in_child`), which takes main's lock (mainlock.hold, taken only here) and waits up to its kind's wait for a change
already running, then is refused naming it. That process is in a session of its own, so a web restart mid-Landing never leaves
main half landed, and the kernel drops the lock if it dies. With the server down the bus refuses the op, so nothing changes main.

A Landing that meets DESIGN.md edits no Architect owns sets them aside first, logged on the Architect page, so edits left by an
Architect that is gone never leave main dirty with no owner, blocking every land.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

from coordinator import bus, mainlock, runs, stopgate
from coordinator.effort import ROOT, Effort

# The server's pid, which the change's own process checks is its parent, so nothing but the server's op runs one.
ENV = "COORD_COMMITTER"

# kind -> (who holds main, as a refusal names it; seconds a change of this kind waits for one running; what to do when refused)
CHANGES = {
    "land": ("a Landing", 30, "land again once it is done"),
    "design-save": ("an architect save", 600, "DESIGN.md is left unsaved, save it again once it is done"),
    "set-aside": ("setting DESIGN.md edits aside", 30, "nothing was set aside; try again once it is done"),
    "role-save": ("a role save", 30, "nothing was saved; save it again once it is done"),
}


def change(kind: str, **args) -> dict | str | None:
    """Run one change to main through the server: its result, or bus.Refused saying why (main held past the kind's wait, a check
    of the change itself, or the server down)."""
    steps = os.environ.get(runs.STEP_ENV) or runs.env().get(runs.STEP_ENV)
    return bus.call("main.change", kind=kind, args=args, steps=steps)


def set_aside(why: str) -> str | None:
    """Put DESIGN.md back to its last save through the committer, keeping unsaved edits as a diff under the Architect page and
    logging it there; the diff's path, or None when there was nothing to keep."""
    page = Effort.architect()
    if kept := change("set-aside", into=str(page.dir / "set-aside")):
        page.log("design-set-aside", why=why, kept=kept)
    return kept


@bus.server_op("main.change", timeout=None)
def _change(kind: str, args: dict, steps: str | None = None):
    # No client timeout: a Landing's tests take minutes and it is never cut off midway (actions.UNTIMED).
    if kind not in CHANGES:
        raise bus.Refused(f"main has no change {kind}; one of {', '.join(CHANGES)}")
    try:
        # A web restart or stop waits for it (stopgate), so its reply is never lost to a stopped server (r41).
        entry = stopgate.enter(f"main.change {kind} ({CHANGES[kind][0]})", lambda: runs.last_step(Path(steps)) if steps else "")
    except stopgate.Closed as closed:
        from coordinator import system
        raise bus.Refused(str(system.LandError(str(closed), "busy")) if kind == "land" else str(closed)) from None
    try:
        return _run_change(kind, args, steps)
    finally:
        stopgate.leave(entry)


def _run_change(kind: str, args: dict, steps: str | None):
    from coordinator import architect
    if kind == "land" and architect.git(ROOT, "status", "--porcelain", "--", architect.DESIGN) and not architect.owned():
        set_aside("orphaned: no Architect running, and a Landing needs main clean")
    return RUN(ROOT, kind, args, steps)


def perform(root: Path, kind: str, args: dict, wait: float):
    """The change itself, holding main once no other change has it within wait seconds: run only in the committer's own
    process (or in-process by tests)."""
    from coordinator import architect, roles, system
    holder, _, again = CHANGES[kind]
    try:
        if kind == "land":
            holder = f"the Landing of {system.git(args['worktree'], 'branch', '--show-current')}"
        runs.step("waiting on the main lock")
        with mainlock.hold(root, holder, wait):
            if kind == "land":
                return system.landing(root, **args)
            if kind == "design-save":
                return architect.commit(root, args["message"])
            if kind == "role-save":
                return roles.commit(root, **args)
            return architect.set_aside(root, args["into"])
    except mainlock.Busy as busy:
        why = f"{busy}; {again}"
        # A Landing's refusal names its kind (system.LandError), so a held main never lifts the worker's ready mark.
        raise bus.Refused(str(system.LandError(why, "busy")) if kind == "land" else why) from None
    except (system.LandError, architect.SaveError, roles.SaveError) as e:
        raise bus.Refused(str(e)) from None


def in_process(root: Path, kind: str, args: dict, steps: str | None):
    return perform(root, kind, args, CHANGES[kind][1])


def in_child(root: Path, kind: str, args: dict, steps: str | None):
    src = str(Path(__file__).resolve().parents[1])
    env = {**os.environ, ENV: str(os.getpid()), "PYTHONPATH": os.pathsep.join(p for p in (src, os.environ.get("PYTHONPATH")) if p)}
    env.pop(runs.STEP_ENV, None)
    if steps:
        env[runs.STEP_ENV] = steps
    proc = subprocess.run([sys.executable, "-m", "coordinator.committer"], input=json.dumps({"root": str(root), "kind": kind, "args": args, "wait": CHANGES[kind][1]}),
                          capture_output=True, text=True, cwd=root, env=env, start_new_session=True)
    try:
        reply = json.loads(proc.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise bus.Refused(f"the committer's {kind} exited {proc.returncode}: " + "\n".join((proc.stdout + proc.stderr).strip().splitlines()[-8:])) from None
    if "refused" in reply:
        raise bus.Refused(reply["refused"])
    return reply["result"]


# How the server op runs a change; tests run it in their own process (tests/conftest.py).
RUN = in_child


def main() -> None:
    if os.environ.get(ENV) != str(os.getppid()):
        print(json.dumps({"refused": "only the web server's main.change op runs a change to main"}))
        return
    job = json.loads(sys.stdin.read())
    try:
        reply = {"result": perform(Path(job["root"]), job["kind"], job["args"], job["wait"])}
    except bus.Refused as e:
        reply = {"refused": str(e)}
    print(json.dumps(reply), flush=True)


if __name__ == "__main__":
    main()
