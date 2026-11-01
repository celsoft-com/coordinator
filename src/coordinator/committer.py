"""The one committer (DESIGN.md gap 13): every change to the live main checkout runs through the server op `main.change`, one
at a time, in the web server; no other code path moves main.

A change is one of CHANGES: a Landing, an architect save, setting unsaved DESIGN.md edits aside, or Sean's role save. The op runs it in a process
of its own (`in_child`), which takes main's lock (mainlock.hold, taken only here) and waits up to its kind's wait for a change
already running, then is refused naming it. That process is in a session of its own, so a web restart mid-Landing never leaves
main half landed, and the kernel drops the lock if it dies. With the server down the bus refuses the op, so nothing changes main.

A Landing is one record on the bus that this process runs phase by phase (landings.py), holding main only from its checked phase
through pushed; its checked phase sets aside DESIGN.md edits no Architect owns, inside that hold, so edits left by an Architect
that is gone never leave main dirty with no owner, blocking every land.
"""
import json
import os
import sys
from pathlib import Path

from coordinator import bus, checkout, landings, mainlock, stopgate  # noqa: F401  landings registers the Landing ops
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
    of the change itself, or the server down). A Landing's args are its record's id, `landing` (landings.py)."""
    return bus.call("main.change", kind=kind, args=args)


def set_aside(why: str) -> str | None:
    """Put DESIGN.md back to its last save through the committer, keeping unsaved edits as a diff under the Architect page and
    logging it there; the diff's path, or None when there was nothing to keep."""
    page = Effort.architect()
    if kept := change("set-aside", into=str(page.dir / "set-aside")):
        page.log("design-set-aside", why=why, kept=kept)
    return kept


@bus.server_op("main.change", timeout=None)
def _change(kind: str, args: dict):
    # No client timeout: a Landing's tests take minutes and it is never cut off midway (actions.UNTIMED).
    if kind not in CHANGES:
        raise bus.Refused(f"main has no change {kind}; one of {', '.join(CHANGES)}")
    return _gated(kind, args)


def finish(id: str):
    """At server start: finish a Landing past its fast-forward from its phase, in the committer's own process (landings.restarted)."""
    return _gated("land", {"landing": id})


def _gated(kind: str, args: dict):
    from coordinator import landings, system
    doing = (lambda: landings.describe(bus.call("landing.get", id=args["landing"]) or {"id": args["landing"], "at": "?"})) if kind == "land" else (lambda: "")
    try:
        # A web restart or stop waits for it (stopgate), so its reply is never lost to a stopped server (r41).
        entry = stopgate.enter(f"main.change {kind} ({CHANGES[kind][0]})", doing)
    except stopgate.Closed as closed:
        raise bus.Refused(str(system.LandError(str(closed), "busy")) if kind == "land" else str(closed)) from None
    try:
        return RUN(ROOT, kind, args)
    except bus.Refused as refused:
        if kind == "land":
            # The committer's process records its own end; one that died before it did is ended here.
            err = system.LandError.of(str(refused))
            bus.call("landing.end", id=args["landing"], refused=err.why, kind=err.kind)
        raise
    finally:
        stopgate.leave(entry)


def perform(root: Path, kind: str, args: dict, wait: float):
    """The change itself, holding main once no other change has it within wait seconds: run only in the committer's own
    process (or in-process by tests). A Landing holds main only through its pushed phase (landings.run)."""
    from coordinator import architect, landings, roles, system
    holder, _, again = CHANGES[kind]
    try:
        if kind == "land":
            holder = f"the Landing of {landings.branch(args['landing'])}"
            return landings.run(args["landing"], root, lambda: mainlock.hold(root, holder, wait))
        with mainlock.hold(root, holder, wait):
            if kind == "design-save":
                return architect.commit(root, args["message"])
            if kind == "role-save":
                return roles.commit(root, **args)
            return architect.set_aside(root, args["into"])
    except mainlock.Busy as busy:
        why = f"{busy}; {again}"
        if kind == "land":
            # A Landing's refusal names its kind (system.LandError), so a held main never lifts the worker's ready mark.
            err = system.LandError(why, "busy")
            bus.call("landing.end", id=args["landing"], refused=err.why, kind=err.kind)
            raise bus.Refused(str(err)) from None
        raise bus.Refused(why) from None
    except (system.LandError, architect.SaveError, roles.SaveError) as e:
        raise bus.Refused(str(e)) from None


def in_process(root: Path, kind: str, args: dict):
    return perform(root, kind, args, CHANGES[kind][1])


def in_child(root: Path, kind: str, args: dict):
    # Only what its own `python -m` needs: this code, the server's pid, the bus it serves (a test's sandbox), and Herdr's
    # connection for retiring the worker; every process it starts in a checkout gets a clean environment of its own
    # (checkout.run), so none of these reaches a worker's tests.
    extra = {**{k: v for k, v in os.environ.items() if k in PASSED or k.startswith("HERDR_")},
             ENV: str(os.getpid()), "PYTHONPATH": str(Path(__file__).resolve().parents[1])}
    proc = checkout.run(root, [sys.executable, "-m", "coordinator.committer"], extra=extra, new_session=True,
                        input=json.dumps({"root": str(root), "kind": kind, "args": args, "wait": CHANGES[kind][1]}))
    try:
        reply = json.loads(proc.stdout.strip().splitlines()[-1])
    except (ValueError, IndexError):
        raise bus.Refused(f"the committer's {kind} exited {proc.returncode}: " + "\n".join((proc.stdout + proc.stderr).strip().splitlines()[-8:])) from None
    if "refused" in reply:
        raise bus.Refused(reply["refused"])
    return reply["result"]


PASSED = ("COORD_BUS_DIR",)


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
