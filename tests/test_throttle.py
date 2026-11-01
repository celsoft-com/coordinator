import json
from datetime import datetime, timedelta, timezone

import pytest

from coordinator import bus, herdr, throttle

VM_STAT = """Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                              64.
Pages active:                            128.
Pages inactive:                          64.
Pages speculative:                       0.
Pages wired down:                        64.
Pages purgeable:                         0.
Pages occupied by compressor:            192.
Swapouts:                                7.
"""

PS = """  100     1  204800   5.0 /usr/local/bin/claude
  101   100  102400  50.0 node
  102   101   10240   1.0 pytest
  200     1  307200   2.0 claude
  300     1  409600   0.5 /Applications/Safari.app/Contents/MacOS/Safari
"""

PS_ENV = """  100 claude --model opus HERDR_PANE_ID=w2:p3 TERM=xterm
  200 claude --resume s-ow HERDR_PANE_ID=w1:p1
"""


@pytest.fixture
def mac(tmp_path, monkeypatch):
    monkeypatch.setattr(throttle, "STATE", tmp_path / "throttle")
    monkeypatch.setattr(throttle, "HISTORY", tmp_path / "throttle" / "history")
    monkeypatch.setattr(throttle, "HOOKS", tmp_path / "hooks")
    monkeypatch.setattr(throttle, "ROOT", tmp_path)
    monkeypatch.setattr(throttle, "launch_agent", lambda: False)
    (tmp_path / "hooks").mkdir()
    (tmp_path / "hooks" / "s-ow.role").write_text("overwatch\n")
    bus.write(["efforts", "conv"], {"settings": {"slug": "conv"}, "roster": {"conv-pages": {"pane_id": "w2:p3", "role": "dev"}}})
    outputs = {
        ("sysctl", "-n", "kern.memorystatus_vm_pressure_level"): "2\n",
        ("sysctl", "-n", "vm.loadavg"): "{ 3.50 2.00 1.00 }\n",
        ("sysctl", "-n", "kern.memorystatus_level"): "12\n",
        ("sysctl", "-n", "hw.memsize"): "8589934592\n",
        ("sysctl", "vm.swapusage"): "vm.swapusage: total = 8192.00M  used = 7270.40M  free = 921.60M  (encrypted)\n",
        ("vm_stat",): VM_STAT,
        ("ps", "-axo", "pid=,ppid=,rss=,%cpu=,comm="): PS,
    }
    monkeypatch.setattr(throttle, "run", lambda *cmd: PS_ENV if cmd[:2] == ("ps", "eww") else outputs[cmd])
    monkeypatch.setattr(herdr, "agents", lambda: [{"pane_id": "w2:p3", "agent_status": "working", "agent_session": {"value": "s-pages"}, "name": "conv-pages"}])
    return tmp_path


def test_a_sample_records_the_machine_and_each_agent_with_its_child_processes(mac):
    s = throttle.sample()
    m = s["machine"]
    assert (m["pressure"], m["free_percent"], m["swap_used_mb"], m["compressed_mb"], m["free_mb"], m["swapouts"]) == ("warn", 12, 7270.4, 3.0, 1.0, 7)
    pages, ow = s["agents"]
    assert (pages["name"], pages["role"], pages["effort"], pages["status"], pages["procs"], pages["rss_mb"], pages["cpu"]) == ("conv-pages", "dev", "conv", "working", 3, 310.0, 56.0)
    assert (ow["role"], ow["session"], ow["pane"]) == ("overwatch", "s-ow", "w1:p1")
    assert s["top"][0] == {"pid": 300, "comm": "Safari", "rss_mb": 400.0, "cpu": 0.5}


def test_a_sample_survives_herdr_being_down(mac, monkeypatch):
    def down():
        raise herdr.HerdrError("no server")

    monkeypatch.setattr(herdr, "agents", down)
    assert [a["role"] for a in throttle.sample()["agents"]] == ["dev", "overwatch"]


def test_history_is_written_per_local_day_and_old_days_are_pruned(mac):
    entry = throttle.sample()
    throttle.append(entry)
    throttle.append(entry)
    day = throttle.local(entry["at"]).date().isoformat()
    assert len(throttle.samples(day)) == 2
    with throttle.day_file(entry["at"]).open("a") as f:
        f.write('{"at": "torn')
    assert len(throttle.samples(day)) == 2
    old = throttle.HISTORY / "2000-01-01.jsonl"
    old.write_text("")
    throttle.prune(entry["at"])
    assert not old.exists() and throttle.day_file(entry["at"]).exists()


def test_a_day_of_samples_reads_back_as_a_timeline(mac):
    base = datetime(2026, 10, 31, 6, 0, tzinfo=timezone.utc).astimezone()
    entry = throttle.sample()
    for minute, pressure, swap in ((0, "normal", 1024.0), (3, "warn", 4096.0), (7, "critical", 7270.4)):
        throttle.append({**entry, "at": (base + timedelta(minutes=minute)).isoformat(), "machine": {**entry["machine"], "pressure": pressure, "swap_used_mb": swap}})
    throttle.append({"at": (base + timedelta(minutes=8)).isoformat(), "error": "ps timed out"})
    lines = throttle.timeline(base.date().isoformat())
    assert len(lines) == 2
    assert lines[0].startswith(base.strftime("%H:%M") + " warn") and "swap  4.0G" in lines[0] and "(2 samples)" in lines[0]
    assert "critical" in lines[1] and "swap  7.1G" in lines[1] and "top agents: conv-pages 310" in lines[1] and "top procs: Safari 400" in lines[1]
    assert throttle.timeline(base.date().isoformat(), since=(base + timedelta(minutes=5)).strftime("%H:%M")) == lines[1:]


def test_status_reports_the_last_sample(mac):
    assert throttle.status()["running"] is False and throttle.status()["last_sample"] is None
    throttle.append(throttle.sample())
    status = throttle.status()
    assert status["last_sample"] and status["last_sample_age_s"] < 60


def test_a_second_recorder_waits_for_the_first_then_takes_over(mac, tmp_path):
    import subprocess
    import sys
    import time

    script = (
        "import sys; from pathlib import Path; from coordinator import throttle; "
        f"throttle.STATE = Path({str(tmp_path / 'throttle')!r}); throttle.HISTORY = throttle.STATE / 'history'; "
        "throttle.sample = lambda: {'at': throttle.now(), 'machine': {}, 'agents': [], 'top': []}; "
        "throttle.record(0.05)"
    )
    first = subprocess.Popen([sys.executable, "-c", script])
    time.sleep(1)
    second = subprocess.Popen([sys.executable, "-c", script])
    time.sleep(1)
    try:
        assert (tmp_path / "throttle" / "pid").read_text() == f"{first.pid} recorder\n" and second.poll() is None
        first.terminate()
        first.wait()
        time.sleep(1)
        assert (tmp_path / "throttle" / "pid").read_text() == f"{second.pid} recorder\n"
    finally:
        first.kill()
        second.kill()


def test_the_servers_throttle_job_waits_for_the_launch_agents_then_takes_over_and_is_never_killed_by_stop(mac, tmp_path):
    import subprocess
    import sys
    import threading
    import time

    from coordinator import jobs

    script = (
        "import sys; from pathlib import Path; from coordinator import throttle; "
        f"throttle.STATE = Path({str(tmp_path / 'throttle')!r}); throttle.HISTORY = throttle.STATE / 'history'; "
        "throttle.sample = lambda: {'at': throttle.now(), 'error': 'test'}; "
        "throttle.record(0.05)"
    )
    recorder = subprocess.Popen([sys.executable, "-c", script])
    try:
        for _ in range(40):
            if throttle.holder():
                break
            time.sleep(0.1)
        assert throttle.holder() == {"pid": recorder.pid, "by": "recorder"}
        sampled = []
        throttle_job = next(j for j in jobs.registry() if j.name == "throttle")
        job = jobs.Job("throttle", 0.05, lambda: sampled.append(1), throttle_job.claim, throttle_job.waiting)
        threading.Thread(target=jobs.run, args=(job, 3), daemon=True).start()
        time.sleep(0.5)
        assert sampled == [] and jobs.runs()["throttle"]["state"] == "waiting" and "takes over" in jobs.runs()["throttle"]["why"]
        recorder.terminate()
        recorder.wait()
        for _ in range(40):
            if len(sampled) == 3:
                break
            time.sleep(0.1)
        assert len(sampled) == 3 and jobs.runs()["throttle"]["state"] == "running" and jobs.runs()["throttle"]["ok"] is True
        import os
        assert throttle.holder() == {"pid": os.getpid(), "by": "server"}
        assert throttle.stop()["throttle"] == "runs in the web server"
    finally:
        recorder.kill()
        if throttle._held:
            throttle._held.close()
            throttle._held = None


def test_the_throttle_step_records_history_and_the_level(mac, monkeypatch):
    from coordinator import limits

    load = limits.load
    monkeypatch.setattr(limits, "load", lambda overrides=None: load({"hard.dry_run": True, **(overrides or {})}))
    throttle.step()
    day = sorted(p.stem for p in throttle.HISTORY.glob("*.jsonl"))[-1]
    assert len(throttle.samples(day)) == 1
    assert bus.read(["throttle", "latest"])["machine"] and not limits.current().get("stale")


def test_a_pid_file_written_before_holders_were_named_reads_as_the_recorder(mac, tmp_path):
    import fcntl

    (tmp_path / "throttle").mkdir(exist_ok=True)
    path = tmp_path / "throttle" / "pid"
    path.write_text("81272\n")
    with path.open("a") as held:
        fcntl.flock(held, fcntl.LOCK_EX)
        assert throttle.holder() == {"pid": 81272, "by": "recorder"}
