import json
import time

from coordinator import agents, bus, heartbeat, herdr
from coordinator.effort import Effort

READY = {"idle", "done"}
ATTENTION = READY | {"blocked"}
SAID = 300
STUCK_AFTER = 180
# Ends printed when an agent's Claude leaves its pane; an end the system made on purpose (stopping, retired) prints
# nothing until the agent leaves the Roster as gone.
LEFT = {"reaped", "exited", "pane-gone"}
# What a Watcher rides out instead of exiting: Herdr or an agent failing, and a bus still unreachable past its client's own
# wait (a long server restart, or a request cut off mid-flight); it prints the error, backs off, and keeps beating.
PASSING = (herdr.HerdrError, agents.AgentError, bus.Busy, OSError)


def transitions(before: dict[str, str], after: dict[str, str]) -> list[tuple[str, str, str | None]]:
    events = []
    for name, status in after.items():
        prev = before.get(name)
        if status != prev and (status in ATTENTION or status in LEFT) and not (prev in READY and status in READY):
            events.append((name, status, prev))
    for name in before.keys() - after.keys():
        events.append((name, "gone", before[name]))
    return events


def fmt(**fields) -> str:
    return " ".join(f"{k}={json.dumps(v, ensure_ascii=False) if isinstance(v, (str, list)) and (' ' in str(v) or not v) else v}" for k, v in fields.items())


def blocked_fields(b: dict) -> dict:
    part = {"part": b["part"], "questions": " | ".join(b["questions"])} if b.get("part") else {}
    if b.get("need") == "question":
        return {"need": "question", **part, "q": b["question"], "options": " | ".join(b["options"])}
    if b.get("need") == "review":
        return {"need": "review", **part, "answers": " | ".join(b["answers"]), "options": " | ".join(b["options"])}
    if b.get("need"):
        return {"need": b["need"], "title": b.get("title", "")}
    return {"need": "unknown", "said": " ".join(b.get("said", "").split())[:SAID]}


def stuck_due(track: dict, states: dict[str, str], at: float) -> tuple[dict, list[tuple[str, int]]]:
    # Re-emit anything still blocked after STUCK_AFTER, then at doubling intervals, so a missed dialog cannot sit unnoticed.
    track = {n: t for n, t in track.items() if states.get(n) == "blocked"}
    due = []
    for name, state in states.items():
        if state != "blocked":
            continue
        t = track.setdefault(name, {"since": at, "sent": 0})
        if at >= t["since"] + STUCK_AFTER * 2 ** t["sent"]:
            while at >= t["since"] + STUCK_AFTER * 2 ** t["sent"]:
                t["sent"] += 1
            due.append((name, int((at - t["since"]) // 60)))
    return track, due


def describe(effort: Effort, name: str, pane: str, status: str, space: str | None = None) -> str:
    who = {"agent": name, **({"space": space} if space else {})}
    if status == "gone":
        return fmt(**who, status="gone")
    if status == "reaped":
        return fmt(**who, status="reaped", note=f"exited for idling; `mcp__bus__tell` to {name} resumes it")
    if status == "exited":
        return fmt(**who, status="exited", note=f"Claude left its pane and nothing recorded why; `mcp__bus__tell` to {name} resumes it")
    if status == "pane-gone":
        return fmt(**who, status="exited", pane="gone", note=f"Herdr closed its pane and nothing recorded why; `mcp__bus__tell` to {name} resumes it in a new pane")
    b = agents.brief(pane, SAID, context=False)
    need = b.get("need")
    if need in ("permission", "trust") and effort.settings.get("auto_approve", True):
        try:
            result = agents.approve(pane)
            effort.log("approved", agent=name, **result)
            stuck = {"stuck": "yes"} if result["after"].get("stuck") else {}
            return fmt(**who, approved=" | ".join([result["approved"], *result["detail"]])[:200], **stuck)
        except agents.AgentError as e:
            return fmt(**who, status="blocked", need=need, error=str(e))
    if status == "blocked" or need:
        return fmt(**who, status="blocked", **blocked_fields(b))
    return fmt(**who, status=status, said=" ".join(b["said"].split())[:SAID])


def left(name: str) -> str:
    """What a Roster agent whose Claude left its still-open pane is, by its bus Lifecycle, never guessed from the pane:
    reaped only when the Reaper recorded it; the end the system is making or made (stopping, retired, stopped, ...);
    else exited, since nothing recorded why it left."""
    lifecycle = (bus.call("agent.get", id=name) or {}).get("lifecycle")
    return "exited" if lifecycle in (None, "setting-up", "starting", "running") else lifecycle


def roster_snapshot(effort: Effort) -> tuple[dict[str, str], dict[str, str], dict[str, str]]:
    snap = herdr.snapshot()
    agents_by_pane = {a["pane_id"]: a for a in snap["agents"]}
    open_panes = {p["pane_id"] for p in snap.get("panes", [])}
    states = {}
    for name, e in effort.roster.items():
        pane = e["pane_id"]
        if agent := agents_by_pane.get(pane):
            states[name] = agent["agent_status"]
            session = (agent.get("agent_session") or {}).get("value")
            if session and session != e.get("session"):
                effort.update_member(name, session=session)
        elif e.get("session") and e.get("kind", "claude") == "claude":
            ended = left(name)
            if pane in open_panes:
                states[name] = ended
            elif ended in ("exited", "reaped"):
                # A pane that is gone is never reaped: the Reaper leaves its pane at a shell.
                states[name] = "pane-gone"
    return states, {name: e["pane_id"] for name, e in effort.roster.items()}, herdr.space_names(snap)


def seen(effort: Effort, key: str) -> dict[str, str]:
    return effort.get("watch", {}).get(key, {})


def remember(effort: Effort, key: str, states: dict[str, str]) -> None:
    bus.merge([*effort.key, "watch"], {key: states})


def roster_step(effort: Effort, before: dict[str, str], carried: set[str] = frozenset()) -> dict[str, str]:
    after, panes, spaces = roster_snapshot(effort)
    events = transitions(before, after) + [(n, "blocked", "blocked") for n in sorted(carried) if after.get(n) == "blocked"]
    track, due = stuck_due(seen(effort, "stuck"), after, time.time())
    minutes = dict(due)
    events += [(n, "blocked", None) for n in minutes if n not in {e[0] for e in events}]
    for name, status, prev in events:
        pane = panes.get(name, name)
        line = describe(effort, name, pane, status, spaces.get(pane)) + (" carried=yes" if prev == status else "") + (f" stuck={minutes[name]}" if name in minutes else "")
        print(line, flush=True)
        effort.log("watch", line=line)
    remember(effort, "agents", after)
    remember(effort, "stuck", track)
    return after


def resume(effort: Effort) -> tuple[dict[str, str], set[str]]:
    roster = effort.roster
    before = {n: s for n, s in seen(effort, "agents").items() if n in roster}
    return before, {n for n, s in before.items() if s == "blocked"}


def ride_out(read, interval: float):
    """A Watcher's reads before its loop, ridden out like the loop: a bus restart at its start prints the error and tries again."""
    while True:
        try:
            return read()
        except PASSING as e:
            print(fmt(error=str(e)), flush=True)
            time.sleep(interval * 5)


def run(effort: Effort, interval: float) -> None:
    # Start from what the last watcher emitted, so a restart prints only real changes plus anything still blocked.
    before, carried = ride_out(lambda: resume(effort), interval)
    while True:
        try:
            heartbeat.beat(f"watch-{effort.slug}")
            before = roster_step(effort, before, carried)
            carried = set()
        except PASSING as e:
            print(fmt(error=str(e)), flush=True)
            time.sleep(interval * 5)
            continue
        time.sleep(interval)


def coordinator_stuck_lines(own: Effort, states: dict[str, str], spaces: dict[str, str]) -> list[str]:
    # A coordinator blocked on its own question is with Sean, who works with Coordinators directly, so only other Dialogs are stuck.
    at = time.time()
    track, due = stuck_due(seen(own, "coordinators_stuck"), states, at)
    lines = []
    for slug, minutes in due:
        try:
            fields = blocked_fields(agents.brief(Effort(slug).settings.get("coordinator_pane"), SAID, context=False))
        except (herdr.HerdrError, agents.AgentError):
            fields = {"need": "unknown"}
        if fields["need"] in ("question", "review"):
            continue
        space = {"space": spaces[slug]} if slug in spaces else {}
        lines.append(fmt(effort=slug, **space, coordinator="blocked", **fields, stuck=minutes))
    remember(own, "coordinators_stuck", track)
    return lines


def coordinator_snapshot() -> tuple[dict[str, str], dict[str, str]]:
    snap = herdr.snapshot()
    live = {a["pane_id"]: a["agent_status"] for a in snap["agents"]}
    names = herdr.space_names(snap)
    states, spaces = {}, {}
    for slug in Effort.all():
        pane = Effort(slug).settings.get("coordinator_pane")
        states[slug] = "running" if live.get(pane) in ("idle", "done", "working", "unknown") else live.get(pane, "stopped")
        if pane in names:
            spaces[slug] = names[pane]
    return states, spaces


def coordinator_lines(before: dict[str, str], after: dict[str, str], spaces: dict[str, str]) -> list[str]:
    # Running and blocked flip whenever Sean answers a coordinator's question, so only starts and stops print; stuck lines cover the rest.
    lines = []
    for slug, state in after.items():
        prev = before.get(slug, "new")
        if prev == "new" or (state != prev and "stopped" in (state, prev)):
            space = {"space": spaces[slug]} if slug in spaces else {}
            requested = {"requested": "yes"} if state == "stopped" and Effort(slug).settings.get("stopped") else {}
            lines.append(fmt(effort=slug, **space, coordinator=state, was=prev, **requested))
    return lines


def stalled_lines(own: Effort) -> list[str]:
    # Every Effort ends done or abandoned; one that has gone quiet is reported once per quiet spell so the Overwatcher pushes it.
    from coordinator import hook

    if bus.read(["system", "paused"]):
        return []
    told, lines = seen(own, "stalled"), []
    for slug in Effort.all():
        progress = Effort(slug).progress()
        if "stalled_hours" in progress and told.get(slug) != progress["active"]:
            told[slug] = progress["active"]
            lines.append(fmt(effort=slug, stalled=progress["stalled_hours"], state=progress["state"]))
    remember(own, "stalled", told)
    return lines


def stale_hold_lines(own: Effort) -> list[str]:
    # A Hold left in place after work resumed is reported once per Hold, so the Overwatcher clears or renews it.
    from coordinator import reporting

    told, lines = seen(own, "stale_holds"), []
    for kind, slugs in (("effort", Effort.all()), ("maintenance", Effort.maintenance_all())):
        for slug in slugs:
            effort = Effort(slug) if kind == "effort" else Effort.maintenance(slug)
            why = reporting.stale_hold(effort)
            key = f"{kind}:{slug}"
            if why and told.get(key) != effort.settings["hold"]["at"]:
                told[key] = effort.settings["hold"]["at"]
                lines.append(fmt(**{kind: slug}, hold="stale", why=why))
    remember(own, "stale_holds", told)
    return lines


def throttle_lines(own: Effort) -> list[str]:
    # Each Throttle event once: events on the bus past the last one this Watcher printed, never a replay of old ones.
    from coordinator import limits

    last = seen(own, "throttle").get("last")
    events = limits.events_since(last if last is not None else 0)
    if last is None:
        # A Watcher's first look: everything from here on is new.
        remember(own, "throttle", {"last": events[-1]["id"] if events else 0})
        return []
    if events:
        remember(own, "throttle", {"last": events[-1]["id"]})
    return [fmt(throttle=e["event"], text=e["text"]) for e in events]


def server_lines(own: Effort) -> list[str]:
    # The web server going down is printed once per outage (a planned restart is none), with the command that starts it again in its own pane.
    from coordinator import server

    now = server.status()
    if now.down == seen(own, "server").get("down", False):
        return []
    remember(own, "server", {"down": now.down})
    return [fmt(server="down", **({"pane": now.pane} if now.pane else {}), run=server.RESTART)] if now.down else []


def overwatch_step(own: Effort, before: dict[str, str], roster_before: dict[str, str], roster_carried: set[str]) -> tuple[dict[str, str], dict[str, str]]:
    after, spaces = coordinator_snapshot()
    roster_after = roster_step(own, roster_before, roster_carried)
    for line in coordinator_lines(before, after, spaces) + coordinator_stuck_lines(own, after, spaces) + stalled_lines(own) + stale_hold_lines(own) + throttle_lines(own) + server_lines(own):
        print(line, flush=True)
    remember(own, "coordinators", after)
    return after, roster_after


def run_overwatch(interval: float) -> None:
    def start():
        own = Effort.overwatch()
        return own, seen(own, "coordinators"), *resume(own)

    own, before, roster_before, roster_carried = ride_out(start, interval)
    while True:
        try:
            heartbeat.beat("overwatch")
            before, roster_before = overwatch_step(own, before, roster_before, roster_carried)
            roster_carried = set()
        except PASSING as e:
            print(fmt(error=str(e)), flush=True)
            time.sleep(interval * 5)
            continue
        time.sleep(interval)
