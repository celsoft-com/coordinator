import json
import time
import tomllib
from datetime import datetime, timezone
from pathlib import Path

from coordinator import agents, bus, ending, herdr, launch, messages, system
from coordinator.effort import ROOT, Effort, now

LIMITS = ROOT / "throttle.toml"
STATE = ROOT / "tmp" / "throttle"
HOOKS = ROOT / "tmp" / "hooks"
SEVERITY = {"normal": 0, "warn": 1, "critical": 2}
# Seconds an exited agent gets to leave after /exit before SIGTERM; the Hard Limit cannot wait the minute others get.
EXIT_SECONDS = 10
# Children before parents: whoever leads an agent outlives it, so it can steer its work away from the cause.
TIERS = {"coordinator": 1, "planner": 1, "maintainer": 2, "overwatch": 3}


def load(overrides: dict | None = None) -> dict:
    limits = tomllib.loads(LIMITS.read_text())
    for key, value in (overrides or {}).items():
        section, _, name = key.partition(".")
        limits[section][name] = value
    return limits


# Each limit: its resource total and current value from a sample, which way crossing it goes, and how it reads.
METRICS = {
    "available": {"total": "memory_mb", "now": lambda m: m["memory_mb"] * m.get("free_percent", 100) / 100, "floor": True, "label": "available memory", "unit": "gb"},
    "swap": {"total": "memory_mb", "now": lambda m: m.get("swap_used_mb", 0), "floor": False, "label": "swap in use", "unit": "gb"},
    "disk_free": {"total": "disk_total_mb", "now": lambda m: m.get("disk_free_mb"), "floor": True, "label": "free disk", "unit": "gb"},
    "load": {"total": "cores", "now": lambda m: (m.get("load") or [0])[0], "floor": False, "label": "load", "unit": "load"},
}


def resources(machine: dict | None = None) -> dict:
    found = {k: (machine or {}).get(k) for k in ("memory_mb", "disk_total_mb", "cores")}
    if not all(found.values()):
        found.update({k: v for k, v in throttle_machine_totals().items() if not found.get(k)})
    return found


def throttle_machine_totals() -> dict:
    from coordinator import throttle

    return throttle.totals()


def resolve(rule: dict, metric: str, total: float) -> float | None:
    # A percentage of the resource, a fixed amount, or both; with both, the stricter wins (higher floor, lower ceiling).
    spec = METRICS[metric]
    scale = 1024 if spec["unit"] == "gb" else 1
    found = [v for v in (rule.get("pct") is not None and total * rule["pct"] / 100, rule.get("gb") is not None and rule["gb"] * scale,
                         rule.get("load") is not None and rule["load"]) if v is not False]
    if not found:
        return None
    return max(found) if spec["floor"] else min(found)


def thresholds(limits: dict, machine: dict | None = None) -> dict:
    totals = resources(machine)
    out = {"resources": totals}
    for name in ("soft", "hard"):
        out[name] = {"pressure": limits[name]["pressure"]}
        for metric, spec in METRICS.items():
            if isinstance(limits[name].get(metric), dict) and totals.get(spec["total"]):
                value = resolve(limits[name][metric], metric, totals[spec["total"]])
                if value is not None:
                    out[name][metric] = round(value / 1024, 2) if spec["unit"] == "gb" else round(value, 2)
    return out


def show(metric: str, value: float) -> str:
    return f"{value / 1024:.1f} GB" if METRICS[metric]["unit"] == "gb" else f"{value:.1f}"


def level(machine: dict, limits: dict) -> tuple[str, list[str]]:
    totals = resources(machine)
    m = {**machine, **totals}
    pressure = SEVERITY.get(machine.get("pressure"), 0)
    for name in ("hard", "soft"):
        rule, why = limits[name], []
        if pressure >= SEVERITY[rule["pressure"]]:
            why.append(f"memory pressure is {machine['pressure']} (limit {rule['pressure']})")
        for metric, spec in METRICS.items():
            if not isinstance(rule.get(metric), dict) or not totals.get(spec["total"]):
                continue
            limit, now_value = resolve(rule[metric], metric, totals[spec["total"]]), spec["now"](m)
            if limit is None or now_value is None:
                continue
            if crossed(metric, now_value, limit):
                why.append(f"{spec['label']} is {show(metric, now_value)} (limit {show(metric, limit)})")
        if why:
            return name, why
    return "ok", []


def crossed(metric: str, value: float, limit: float) -> bool:
    return value <= limit if METRICS[metric]["floor"] else value >= limit


def gauges(machine: dict, limits: dict) -> list[dict]:
    """Each limited resource as the sample has it: the current value, the Soft and Hard Limits as resolved for this Mac
    (None where unset), the full scale for drawing it, and the worst level it alone has crossed. Values in GB or load."""
    totals = resources(machine)
    m = {**machine, **totals}
    out = []
    for metric, spec in METRICS.items():
        total, now_value = totals.get(spec["total"]), spec["now"](m)
        if not total or now_value is None:
            continue
        scale = 1024 if spec["unit"] == "gb" else 1
        marks = {name: (resolve(limits[name][metric], metric, total) if isinstance(limits[name].get(metric), dict) else None)
                 for name in ("soft", "hard")}
        past = next((name for name in ("hard", "soft") if marks[name] is not None and crossed(metric, now_value, marks[name])), "ok")
        out.append({"metric": metric, "label": spec["label"], "unit": spec["unit"], "floor": spec["floor"], "past": past,
                    "now": now_value / scale, "max": max(total, now_value, *(v for v in marks.values() if v is not None)) / scale,
                    **{name: (None if v is None else v / scale) for name, v in marks.items()}})
    return out


def tier(agent: dict) -> int | None:
    role = agent.get("role")
    if role in (None, "sean"):
        return None
    return TIERS.get(role, 0)


def last_sean(session: str | None) -> float:
    path = HOOKS / f"{session}.attention.json" if session else None
    return json.loads(path.read_text()).get("sean", 0) if path and path.exists() else 0


def work_of(agent: dict) -> tuple[str, str] | None:
    if agent.get("plan"):
        return ("plan", agent["plan"])
    if agent.get("effort") and agent["effort"] != "overwatch":
        return ("effort", agent["effort"])
    return None


def ranked(sample_agents: list[dict]) -> list[dict]:
    keys = priorities([a for a in sample_agents if tier(a) is not None])
    return [{"kind": kind, "slug": slug, "deadline": key[0] == 1} for (kind, slug), key in sorted(keys.items(), key=lambda kv: kv[1], reverse=True)]


def priorities(sample_agents: list[dict]) -> dict[tuple[str, str], tuple]:
    # The work Sean talked to most recently matters most, unless he set a deadline on something; a higher key is kept longer.
    seen: dict[tuple[str, str], float] = {}
    for a in sample_agents:
        if (work := work_of(a)) and a.get("role") in ("coordinator", "planner"):
            seen[work] = max(seen.get(work, 0), last_sean(a.get("session")))
    keys = {}
    for work in {w for a in sample_agents if (w := work_of(a))}:
        deadline = Effort(work[1]).settings.get("deadline") if work[0] == "effort" and work[1] in Effort.all() else None
        due = datetime.fromisoformat(deadline).astimezone().timestamp() if deadline else None
        keys[work] = (1, -due) if due else (0, seen.get(work, 0))
    return keys


def order(sample: dict) -> list[dict]:
    """Who the Hard Limit exits, first to last: the culprit, then children, leads, the Maintainer, and the Overwatcher, least important work first."""
    ours = [a for a in sample.get("agents", []) if tier(a) is not None]
    if not ours:
        return []
    keys = priorities(ours)
    rank = lambda a: keys.get(work_of(a), (0, 0))
    candidates = [a for a in ours if tier(a) < TIERS["overwatch"]]
    culprit = max(candidates, key=lambda a: a["rss_mb"]) if candidates else None
    rest = sorted((a for a in ours if a is not culprit), key=lambda a: (tier(a), rank(a), -a["rss_mb"]))
    picked = ([{**culprit, "why": "largest memory use of any agent"}] if culprit else []) + [{**a, "why": "lower priority" if tier(a) < TIERS["overwatch"] else "the Overwatcher goes last"} for a in rest]
    return picked


def describe(a: dict) -> str:
    who = a.get("name") or a.get("role")
    where = f" in {a['effort']}" if a.get("effort") and a["effort"] != "overwatch" else f" for Plan {a['plan']}" if a.get("plan") else ""
    kids = ", ".join(f"{c['comm']} {c['rss_mb']:.0f} MB" for c in a.get("children", [])[:3])
    return f"{who} ({a.get('role')}{where}) using {a['rss_mb'] / 1024:.1f} GB across {a.get('procs', 1)} processes" + (f", mostly {kids}" if kids else "")


# Episode state: one incident per spell over the Hard Limit, so a dry run is written once, not every 15 seconds.
def episode() -> dict:
    path = STATE / "episode.json"
    return json.loads(path.read_text()) if path.exists() else {}


def save_episode(data: dict | None) -> None:
    path = STATE / "episode.json"
    STATE.mkdir(parents=True, exist_ok=True)
    if data is None:
        path.unlink(missing_ok=True)
    else:
        path.write_text(json.dumps(data, indent=2) + "\n")


def incident_path(started: str) -> Path:
    return STATE / "incidents" / f"{started.replace(':', '')}.json"


def write_incident(ep: dict) -> Path:
    path = incident_path(ep["started"])
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(ep, indent=2) + "\n")
    lines = [f"# Throttle incident {ep['started']}", "", f"Cause: {ep['cause']}", f"Machine: {', '.join(ep['why'])}.", ""]
    if ep.get("dry_run"):
        lines += ["Dry run: nothing was exited. The Hard Limit would have exited, in this order:", *[f"{i}. {d}" for i, d in enumerate(ep["plan"], 1)]]
    else:
        lines += ["Exited, in order (Sessions kept, so each can be resumed):", *[f"- {x['at']}: {x['agent']}" for x in ep.get("exited", [])]]
    if ep.get("ended"):
        lines += ["", f"Back under the Hard Limit at {ep['ended']}."]
    path.with_suffix(".md").write_text("\n".join(lines) + "\n")
    return path


def exit_agent(agent: dict, why: list[str]) -> str | None:
    """End the agent's Session, interrupting any turn, and set the exit on its Lifecycle; returns its Agent ID, None for one the bus never knew."""
    found = bus.call("agent.find", pane=agent.get("pane"), session=agent.get("session"))
    agent_id = found["id"] if found else None
    ending.end(agent.get("pane"), agent_id, "throttled", f"the Throttle exited it at the Hard Limit: {', '.join(why)}",
               pid=agent.get("pid"), interrupt=True, seconds=EXIT_SECONDS)
    return agent_id


def tell_parent(agent_id: str | None, text: str) -> str:
    """Report an exit to the agent's lead through the bus, as a Failure that stays open."""
    event("exited", text)
    if not agent_id:
        return "overwatcher"
    return bus.call("failure.raise", agent=agent_id, kind="throttled", text=text)["to"]


EVENTS_KEPT = 500


def event(kind: str, text: str, **data) -> None:
    # Every level change and action reaches the Overwatcher once, as a line its Watcher prints from the bus.
    bus.call("throttle.event", entry={"at": now(), "event": kind, "text": text, **data})


def events_since(last: int) -> list[dict]:
    return [e for e in bus.read(["throttle", "events"], []) if e["id"] > last]


@bus.op("throttle.event")
def _event(state, caller, entry):
    throttle = state.setdefault("throttle", {})
    throttle["event_ids"] = throttle.get("event_ids", 0) + 1
    throttle["events"] = [*throttle.get("events", []), {"id": throttle["event_ids"], **entry}][-EVENTS_KEPT:]
    return throttle["event_ids"]


# A level older than this means no Throttle is sampling.
STALE_SECONDS = 120
# How long a start waits for a fresh level before it is refused, as when the web server has just come up.
FRESH_WAIT = 30


def current() -> dict:
    # The level the last sample found, kept on the bus; with none, or a stale one, no Throttle is sampling.
    data = bus.read(["throttle", "level"])
    if not data:
        return {"level": "ok", "why": [], "stale": True}
    age = (datetime.now(timezone.utc) - datetime.fromisoformat(data["at"])).total_seconds()
    return data if age <= STALE_SECONDS else {"level": "ok", "why": [], "stale": True}


def refusal(wait: float | None = None) -> str | None:
    """Why no agent may start now, or None.

    The web server always runs a Throttle (its own job, or waiting on the one holding the lock), so a stale level means
    sampling stopped and starts would be unguarded: it refuses them, after waiting up to FRESH_WAIT for a first sample.
    """
    deadline = time.monotonic() + (FRESH_WAIT if wait is None else wait)
    while (level := current()).get("stale") and time.monotonic() < deadline:
        time.sleep(1)
    if level.get("stale"):
        return (f"the Throttle has taken no sample for over {STALE_SECONDS} seconds, so memory is unguarded and no agent starts; "
                "see the Throttle job in the Web Page's health box and `coord throttle status`")
    if level["level"] != "ok":
        return f"the {level['level']} memory limit is reached ({', '.join(level['why'])}); no agent starts until memory recovers"
    return None


def track(entry: dict, name: str, why: list[str], victims: list[dict], dry_run: bool) -> None:
    prev = (bus.read(["throttle", "level"]) or {}).get("level", "ok")
    bus.write(["throttle", "level"], {"level": name, "why": why, "at": now()})
    if name == prev:
        return
    if name == "soft":
        event("soft", f"Soft Limit reached: {', '.join(why)}. New agents are refused until memory recovers; pause lower-priority work.", why=why)
    elif name == "hard":
        head = ", ".join(describe(v) for v in victims[:3]) or "no agent of this system"
        event("hard", f"Hard Limit reached: {', '.join(why)}. " + (f"Dry run: it would exit {head}, and nothing was exited." if dry_run else f"Exiting agents, starting with {head}."), why=why, dry_run=dry_run)
    else:
        event("ok", f"Memory is back under the limits (was {prev}); agents may start again.", was=prev)


def restart_overwatcher(pane: str, incident: Path) -> None:
    # Fresh, not resumed: a resumed Overwatcher would carry the context that led here.
    herdr.start_agent("overwatch", pane, "claude", launch.claude_args("overwatch"), force=True)
    messages.brief("overwatch", f"THROTTLE>OW: you were exited at the Hard Limit and restarted fresh. Read {incident.with_suffix('.md')} before anything else, then restart the work in priority order without repeating the cause.")


def enforce(entry: dict, limits: dict | None = None) -> dict:
    """Run once per sample: open, act on, or close a Hard Limit episode."""
    if "machine" not in entry:
        return {"level": "unknown"}
    limits = limits or load()
    name, why = level(entry["machine"], limits)
    track(entry, name, why, order(entry) if name == "hard" else [], limits["hard"].get("dry_run", True))
    ep = episode()
    if name != "hard":
        if ep:
            ep["ended"] = entry["at"]
            path = write_incident(ep)
            save_episode(None)
            event("incident", f"Incident report: {path.with_suffix('.md')}", report=str(path.with_suffix(".md")))
            if not ep.get("dry_run"):
                if ep.get("overwatcher_pane"):
                    restart_overwatcher(ep["overwatcher_pane"], path)
        return {"level": name, "why": why}
    victims = order(entry)
    dry_run = limits["hard"].get("dry_run", True)
    if not ep:
        cause = describe(victims[0]) if victims else "no agent of this system is running; the pressure is from Sean's own work"
        ep = {"started": entry["at"], "dry_run": dry_run, "why": why, "cause": cause, "plan": [describe(v) for v in victims], "exited": []}
        save_episode(ep)
        write_incident(ep)
    if dry_run or not victims:
        return {"level": name, "why": why, "dry_run": dry_run, "would_exit": [describe(v) for v in victims]}
    victim = victims[0]
    try:
        agent_id = exit_agent(victim, why)
    except agents.AgentError as e:
        # Still running after SIGTERM: it stays first in the order, so the next sample tries it again.
        event("exit-failed", f"The Throttle could not exit {describe(victim)}: {e}")
        return {"level": name, "why": why, "exit_failed": describe(victim), "error": str(e)}
    ep["exited"].append({"at": now(), "agent": describe(victim), "pane": victim.get("pane"), "session": victim.get("session")})
    if victim.get("role") == "overwatch":
        ep["overwatcher_pane"] = victim.get("pane")
    save_episode(ep)
    path = write_incident(ep)
    if victim.get("effort") and victim["effort"] != "overwatch" and victim["effort"] in Effort.all():
        effort = Effort(victim["effort"])
        effort.update_settings(hold={"reason": f"the Throttle exited agents at the Hard Limit; see {path.with_suffix('.md')}", "at": now()})
        effort.log("hold", reason="Throttle exited agents at the Hard Limit")
    told = tell_parent(agent_id, f"The Throttle exited {describe(victim)} because {', '.join(why)}. Its Session is kept; resume it only once the cause is avoided. Incident report: {path.with_suffix('.md')}")
    return {"level": name, "why": why, "exited": describe(victim), "told": told}
