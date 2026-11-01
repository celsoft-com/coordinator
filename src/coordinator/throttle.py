import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

from coordinator import bus, herdr, limits
from coordinator.effort import ROOT, now

STATE = ROOT / "tmp" / "throttle"
HISTORY = STATE / "history"
HOOKS = ROOT / "tmp" / "hooks"
INTERVAL_SECONDS = 15
KEEP_DAYS = 7
TOP = 8
PRESSURE = {1: "normal", 2: "warn", 4: "critical"}


def run(*cmd: str) -> str:
    return subprocess.run(cmd, capture_output=True, text=True, timeout=20).stdout


def mb(value: str) -> float:
    number, unit = float(value[:-1]), value[-1]
    return round(number * {"K": 1 / 1024, "M": 1, "G": 1024}[unit], 1)


def parse_swap(text: str) -> dict:
    found = dict(re.findall(r"(total|used|free) = ([\d.]+[KMG])", text))
    return {f"swap_{k}_mb": mb(v) for k, v in found.items()}


def parse_vm_stat(text: str) -> dict:
    page = int(re.search(r"page size of (\d+) bytes", text).group(1))
    pages = {k.strip().lower(): int(v) for k, v in re.findall(r"^([^:\n]+):\s+(\d+)\.$", text, re.M)}
    keys = {"free": "pages free", "active": "pages active", "inactive": "pages inactive", "speculative": "pages speculative",
            "wired": "pages wired down", "compressed": "pages occupied by compressor", "purgeable": "pages purgeable"}
    out = {f"{name}_mb": round(pages.get(key, 0) * page / 2**20, 1) for name, key in keys.items()}
    out["swapouts"] = pages.get("swapouts", 0)
    return out


def totals() -> dict:
    disk = shutil.disk_usage(Path.home())
    return {"memory_mb": int(run("sysctl", "-n", "hw.memsize").strip() or 0) // 2**20, "cores": os.cpu_count() or 1, "disk_total_mb": disk.total // 2**20}


def machine() -> dict:
    level = run("sysctl", "-n", "kern.memorystatus_vm_pressure_level").strip()
    loads = run("sysctl", "-n", "vm.loadavg").strip("{} \n").split()
    return {
        "pressure": PRESSURE.get(int(level or 0), level or "unknown"),
        "free_percent": int(run("sysctl", "-n", "kern.memorystatus_level").strip() or 0),
        "memory_mb": int(run("sysctl", "-n", "hw.memsize").strip() or 0) // 2**20,
        "load": [float(x) for x in loads[:3]],
        "cores": os.cpu_count() or 1,
        **disk(),
        **parse_swap(run("sysctl", "vm.swapusage")),
        **parse_vm_stat(run("vm_stat")),
    }


def disk() -> dict:
    # The volume that holds Sean's files and swap's growth, not the read-only system volume.
    usage = shutil.disk_usage(Path.home())
    return {"disk_total_mb": usage.total // 2**20, "disk_free_mb": usage.free // 2**20}


def parse_ps(text: str) -> dict[int, dict]:
    procs = {}
    for line in text.splitlines():
        parts = line.split(None, 4)
        if len(parts) == 5:
            pid, ppid, rss, cpu, comm = parts
            procs[int(pid)] = {"pid": int(pid), "ppid": int(ppid), "rss_kb": int(rss), "cpu": float(cpu), "comm": comm.strip()}
    return procs


def tree(procs: dict[int, dict], root: int) -> list[dict]:
    children = defaultdict(list)
    for p in procs.values():
        children[p["ppid"]].append(p["pid"])
    found, stack = [], [root]
    while stack:
        pid = stack.pop()
        if pid in procs:
            found.append(procs[pid])
            stack.extend(children[pid])
    return found


def claude_env(pids: list[int]) -> dict[int, dict[str, str]]:
    if not pids:
        return {}
    env = {}
    for line in run("ps", "eww", "-o", "pid=,command=", "-p", ",".join(map(str, pids))).splitlines():
        pid, _, command = line.strip().partition(" ")
        env[int(pid)] = {**dict(re.findall(r"\b(HERDR_PANE_ID|COORD_EFFORT|COORD_PLAN)=(\S+)", command)),
                         **({"resume": m.group(1)} if (m := re.search(r"--resume\s+(\S+)", command)) else {})}
    return env


def roles() -> dict[str, dict]:
    # Who each Session is, from the role files the role hook writes and every Effort's Roster.
    by_pane, by_session = {}, {}
    for path in HOOKS.glob("*.role") if HOOKS.is_dir() else []:
        found = {"role": path.read_text().strip()}
        for key, suffix in (("effort", ".effort"), ("plan", ".plan")):
            if (extra := path.with_suffix(suffix)).exists():
                found[key] = extra.read_text().strip()
        by_session[path.stem] = found
    state = bus.snapshot()
    rosters = [(slug, e.get("roster", {})) for slug, e in state.get("efforts", {}).items()]
    rosters.append(("overwatch", state.get("overwatch", {}).get("roster", {})))
    for slug, roster in rosters:
        for name, member in roster.items():
            if member.get("pane_id"):
                by_pane[member["pane_id"]] = {"name": name, "effort": slug, "role": member.get("role") or "dev"}
    return {"pane": by_pane, "session": by_session}


def agents(procs: dict[int, dict]) -> list[dict]:
    claude = [p["pid"] for p in procs.values() if Path(p["comm"]).name == "claude"]
    env = claude_env(claude)
    try:
        live = {a["pane_id"]: a for a in herdr.agents()}
    except herdr.HerdrError:
        live = {}
    who = roles()
    found = []
    for pid in claude:
        e = env.get(pid, {})
        pane = e.get("HERDR_PANE_ID")
        agent = live.get(pane, {})
        session = (agent.get("agent_session") or {}).get("value") or e.get("resume")
        member = who["pane"].get(pane) or who["session"].get(session) or {"role": "sean"}
        if e.get("COORD_EFFORT") and member["role"] == "sean":
            member = {"role": "coordinator", "effort": e["COORD_EFFORT"]}
        if e.get("COORD_PLAN") and member["role"] == "sean":
            member = {"role": "planner", "plan": e["COORD_PLAN"]}
        procs_in = tree(procs, pid)
        found.append({
            "pid": pid, "pane": pane, "session": session, "name": agent.get("name") or member.get("name"), "status": agent.get("agent_status"),
            **{k: v for k, v in member.items() if k != "name"},
            "rss_mb": round(sum(p["rss_kb"] for p in procs_in) / 1024, 1), "cpu": round(sum(p["cpu"] for p in procs_in), 1), "procs": len(procs_in),
            "children": [{"comm": Path(p["comm"]).name, "rss_mb": round(p["rss_kb"] / 1024, 1)} for p in sorted(procs_in[1:], key=lambda p: -p["rss_kb"])[:3]],
        })
    return sorted(found, key=lambda a: -a["rss_mb"])


def sample() -> dict:
    procs = parse_ps(run("ps", "-axo", "pid=,ppid=,rss=,%cpu=,comm="))
    top = sorted(procs.values(), key=lambda p: -p["rss_kb"])[:TOP]
    return {
        "at": now(),
        "machine": machine(),
        "agents": agents(procs),
        "top": [{"pid": p["pid"], "comm": Path(p["comm"]).name, "rss_mb": round(p["rss_kb"] / 1024, 1), "cpu": p["cpu"]} for p in top],
    }


def local(at: str) -> datetime:
    return datetime.fromisoformat(at).astimezone()


def day_file(at: str) -> Path:
    # Files and the timeline use the Mac's local time, which is how Sean reads the clock.
    return HISTORY / f"{local(at).date().isoformat()}.jsonl"


def append(entry: dict) -> None:
    # Flushed to disk every sample, so a crash loses at most the sample being taken.
    HISTORY.mkdir(parents=True, exist_ok=True)
    with day_file(entry["at"]).open("a") as f:
        f.write(json.dumps(entry, separators=(",", ":")) + "\n")
        f.flush()
        os.fsync(f.fileno())
    share(entry)


def prune(today: str) -> None:
    cutoff = (local(today) - timedelta(days=KEEP_DAYS)).date().isoformat()
    for path in HISTORY.glob("*.jsonl"):
        if path.stem < cutoff:
            path.unlink()


_held = None


def claim(by: str) -> None:
    """Block until this process holds the Throttle's pid lock, so only one Throttle ever samples; who holds it is written in the pid file."""
    global _held
    STATE.mkdir(parents=True, exist_ok=True)
    lock = (STATE / "pid").open("a+")
    # Wait rather than exit, so a waiting Throttle takes over the moment the one holding the lock stops.
    fcntl.flock(lock, fcntl.LOCK_EX)
    lock.seek(0)
    lock.truncate()
    lock.write(f"{os.getpid()} {by}\n")
    lock.flush()
    _held = lock


def step() -> dict:
    """One sample: appended to History, shared on the bus, and acted on at the limits."""
    try:
        entry = sample()
    except (OSError, subprocess.SubprocessError, ValueError) as e:
        entry = {"at": now(), "error": str(e)}
    append(entry)
    prune(entry["at"])
    try:
        return limits.enforce(entry)
    except (OSError, ValueError, KeyError, herdr.HerdrError, bus.Refused) as e:
        append({"at": now(), "error": f"limits: {e}"})
        raise


def record(interval: float = INTERVAL_SECONDS) -> None:
    claim("recorder")
    os.nice(10)
    while True:
        try:
            step()
        except (OSError, ValueError, KeyError, herdr.HerdrError, bus.Refused):
            pass
        time.sleep(interval)


LABEL = "com.seanodell.coordinator-throttle"


def launch_agent() -> bool:
    uid = os.getuid()
    return any(subprocess.run(["launchctl", "print", f"{domain}/{uid}/{LABEL}"], capture_output=True).returncode == 0 for domain in ("gui", "user"))


def holder() -> dict | None:
    """The process holding the Throttle's pid lock, and what it is: `server` for the web server's job, `recorder` otherwise."""
    path = STATE / "pid"
    if not path.exists():
        return None
    with path.open() as f:
        try:
            fcntl.flock(f, fcntl.LOCK_SH | fcntl.LOCK_NB)
            fcntl.flock(f, fcntl.LOCK_UN)
            return None
        except BlockingIOError:
            pid, _, by = path.read_text().strip().partition(" ")
            return {"pid": int(pid or 0), "by": by or "recorder"} if pid else None


def running() -> int | None:
    return (holder() or {}).get("pid")


def start() -> dict:
    if pid := running():
        return {"throttle": "running", "pid": pid, "launch_agent": launch_agent()}
    if launch_agent():
        return {"throttle": "starting", "launch_agent": True, "note": "the LaunchAgent restarts it on its own"}
    STATE.mkdir(parents=True, exist_ok=True)
    log = (STATE / "stderr.log").open("a")
    proc = subprocess.Popen([sys.executable, "-m", "coordinator.throttle", "record"], stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                            start_new_session=True, cwd=str(ROOT))
    for _ in range(20):
        time.sleep(0.25)
        if running():
            break
    return {"throttle": "started", "pid": proc.pid}


def stop() -> dict:
    held = holder()
    if not held:
        return {"throttle": "not running"}
    pid = held["pid"]
    if held["by"] == "server":
        return {"throttle": "runs in the web server", "pid": pid, "note": "it is a job of the web server and stops only with it"}
    os.kill(pid, 15)
    note = {"note": "the LaunchAgent starts a new one within 30 seconds"} if launch_agent() else {}
    return {"throttle": "stopped", "pid": pid, **note}


def samples(day: str) -> list[dict]:
    path = HISTORY / f"{day}.jsonl"
    found = []
    for line in path.read_text().splitlines() if path.exists() else []:
        try:
            found.append(json.loads(line))
        except ValueError:
            continue
    return found


def share(entry: dict) -> None:
    # History stays in its day files; the newest full sample is bus state, which the Web Page reads with the rest.
    if "machine" not in entry:
        return
    try:
        bus.write(["throttle", "latest"], entry)
    except (Exception, bus.Refused):
        pass


def latest(max_age_s: int = 120) -> dict | None:
    entry = bus.read(["throttle", "latest"])
    if not entry:
        return None
    age = (datetime.now(timezone.utc) - datetime.fromisoformat(entry["at"])).total_seconds()
    return entry if age <= max_age_s else None


def status() -> dict:
    held = holder() or {}
    days = sorted(p.stem for p in HISTORY.glob("*.jsonl")) if HISTORY.is_dir() else []
    last = samples(days[-1])[-1:] if days else []
    age = (datetime.now(timezone.utc) - datetime.fromisoformat(last[0]["at"])).total_seconds() if last else None
    return {"running": bool(held), "pid": held.get("pid"), "by": held.get("by"), "launch_agent": launch_agent(), "days": days, "last_sample": last[0]["at"] if last else None,
            **({"last_sample_age_s": int(age)} if age is not None else {})}


SEVERITY = {"normal": 0, "warn": 1, "critical": 2}


def timeline(day: str, since: str | None = None, every_minutes: int = 5) -> list[str]:
    """One line per bucket: the worst pressure and swap in it, and the biggest agents and processes at its peak."""
    buckets: dict[str, list[dict]] = defaultdict(list)
    for s in samples(day):
        t = local(s["at"])
        if "machine" not in s or (since and t.strftime("%H:%M") < since):
            continue
        start_at = t.replace(minute=t.minute - t.minute % every_minutes, second=0)
        buckets[start_at.strftime("%H:%M")].append(s)
    lines = []
    for at in sorted(buckets):
        group = buckets[at]
        peak = max(group, key=lambda s: (SEVERITY.get(s["machine"]["pressure"], 0), s["machine"].get("swap_used_mb", 0)))
        m = peak["machine"]
        agents_mb = sum(a["rss_mb"] for a in peak["agents"])
        big = ", ".join(f"{a.get('name') or a.get('role')} {a['rss_mb']:.0f}" for a in peak["agents"][:3])
        procs = ", ".join(f"{p['comm']} {p['rss_mb']:.0f}" for p in peak["top"][:3])
        lines.append(
            f"{at} {m['pressure']:<8} free {m['free_percent']:>3}% swap {m.get('swap_used_mb', 0) / 1024:4.1f}G "
            f"compressed {m['compressed_mb'] / 1024:4.1f}G agents {len(peak['agents']):>2} {agents_mb / 1024:4.1f}G "
            f"load {m['load'][0]:.1f} | top agents: {big or 'none'} | top procs: {procs} ({len(group)} samples)"
        )
    return lines


if __name__ == "__main__" and sys.argv[1:] == ["record"]:
    record()
