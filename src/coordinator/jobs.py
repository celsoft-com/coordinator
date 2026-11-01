"""Server jobs: the work the web server runs beside the bus, each in a thread of its own.

A job is never part of the waker loop: a job may take seconds (the Throttle calls ps and Herdr, and exits agents), and
the waker must never wait on it, nor it on the waker. Each job owns its thread and its errors, so one failing never
stops another. Every job starts from REGISTRY, and its last run is bus state, which the Web Page's health box reads.
"""
import threading
import time
from dataclasses import dataclass
from typing import Callable

from coordinator import bus
from coordinator.effort import now


@dataclass(frozen=True)
class Job:
    name: str
    every: float
    step: Callable[[], object]
    # Blocks until this job may run, such as the Throttle waiting for its pid lock; `waiting` says why while it does.
    claim: Callable[[], None] | None = None
    waiting: str = ""


def registry() -> list[Job]:
    from coordinator import architect, architect_queue, outbox, reaper, throttle

    return [
        Job("throttle", throttle.INTERVAL_SECONDS, throttle.step, lambda: throttle.claim("server"),
            "another Throttle holds the lock, such as one `coord throttle start` began; this one takes over when it stops"),
        Job("reaper", reaper.INTERVAL_SECONDS, reaper.step),
        Job("quiet-meeting", architect.QUIET_EVERY, architect.quiet_step),
        Job("architect", architect_queue.INTERVAL_SECONDS, architect_queue.step),
        Job("outbox", outbox.INTERVAL_SECONDS, outbox.step),
    ]


@bus.op("job.run")
def _run(state, caller, job, entry):
    jobs = state.setdefault("jobs", {})
    jobs[job] = {**jobs.get(job, {}), **entry}
    return jobs[job]


@bus.op("job.prune")
def _prune(state, caller, keep):
    # A job no longer in the registry (renamed, dropped, or written by a test) has no thread to update it, so its last run would show forever.
    jobs = state.get("jobs", {})
    gone = sorted(set(jobs) - set(keep))
    for name in gone:
        del jobs[name]
    return gone


def prune() -> list[str]:
    """Drop every job entry on the bus that is not in the registry; returns the names dropped."""
    return bus.call("job.prune", keep=[job.name for job in registry()])


def note(name: str, **entry) -> None:
    try:
        bus.call("job.run", job=name, entry=entry)
    except (Exception, bus.Refused):
        pass


def run(job: Job, rounds: int | None = None) -> None:
    """Run one job for the life of the server (or `rounds` steps, for tests), keeping its last run on the bus."""
    if job.claim:
        note(job.name, state="waiting", since=now(), why=job.waiting)
        job.claim()
    note(job.name, state="running", since=now(), why="")
    done = 0
    while rounds is None or done < rounds:
        began = time.monotonic()
        try:
            job.step()
            note(job.name, last=now(), seconds=round(time.monotonic() - began, 2), ok=True, error="")
        except (Exception, SystemExit) as e:
            # A refused bus op is a SystemExit; a job keeps going whatever one step hit.
            note(job.name, last=now(), seconds=round(time.monotonic() - began, 2), ok=False, error=f"{type(e).__name__}: {e}"[:300])
        done += 1
        if rounds is None or done < rounds:
            time.sleep(job.every)


def start(jobs: list[Job] | None = None, rounds: int | None = None) -> list[threading.Thread]:
    """Start each job in its own thread, for the life of the server unless `rounds` is given; the registry's start drops entries of jobs it no longer runs."""
    if jobs is None:
        try:
            prune()
        except (Exception, bus.Refused):
            pass
    threads = [threading.Thread(target=run, args=(job, rounds), name=f"job-{job.name}", daemon=True) for job in (registry() if jobs is None else jobs)]
    for thread in threads:
        thread.start()
    return threads


def runs() -> dict:
    """Each job's last run as the bus holds it: state (waiting or running), since, why it waits, last, seconds, ok, error."""
    return bus.read(["jobs"]) or {}
