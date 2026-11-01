import threading
import time

from coordinator import jobs, web


def test_every_job_starts_from_the_one_registry_and_the_throttle_is_one():
    assert [job.name for job in jobs.registry()] == ["throttle"]


def test_a_failing_step_is_recorded_and_the_job_keeps_going():
    calls = []

    def step():
        calls.append(1)
        if len(calls) == 1:
            raise OSError("ps timed out")

    jobs.run(jobs.Job("demo", 0, step), rounds=1)
    assert jobs.runs()["demo"]["ok"] is False and jobs.runs()["demo"]["error"] == "OSError: ps timed out"
    jobs.run(jobs.Job("demo", 0, step), rounds=1)
    assert len(calls) == 2 and jobs.runs()["demo"]["ok"] is True and jobs.runs()["demo"]["error"] == ""


def test_one_job_failing_never_stops_another():
    ran = []

    def broken():
        raise SystemExit("refused")

    threads = jobs.start([jobs.Job("broken", 0.01, broken), jobs.Job("fine", 0.01, lambda: ran.append(1))])
    time.sleep(0.2)
    assert all(t.is_alive() for t in threads) and len(ran) > 2
    assert jobs.runs()["broken"]["ok"] is False and jobs.runs()["fine"]["ok"] is True


def test_a_job_waits_on_its_claim_and_says_why():
    gate = threading.Event()
    job = jobs.Job("gated", 0, lambda: None, gate.wait, "another one holds the lock")
    thread = threading.Thread(target=jobs.run, args=(job, 1), daemon=True)
    thread.start()
    time.sleep(0.1)
    assert jobs.runs()["gated"]["state"] == "waiting" and jobs.runs()["gated"]["why"] == "another one holds the lock"
    gate.set()
    thread.join(2)
    assert jobs.runs()["gated"]["state"] == "running" and jobs.runs()["gated"]["why"] == "" and jobs.runs()["gated"]["ok"] is True


def test_the_health_box_shows_each_jobs_last_run():
    html = web._health({"overwatcher": "idle", "watchers": (1, 1), "jobs": {
        "throttle": {"state": "running", "last": "2026-11-01T04:00:00+00:00", "ok": False, "error": "OSError: ps timed out", "why": ""},
        "reaper": {"state": "waiting", "why": "another holds the lock"},
    }})
    assert "Throttle job" in html and "failing · last" in html and "OSError: ps timed out" in html
    assert "Reaper job" in html and "waiting" in html and "another holds the lock" in html
