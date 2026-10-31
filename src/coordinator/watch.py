import json
import time

from coordinator import agents, heartbeat, herdr
from coordinator.effort import Effort

READY = {"idle", "done"}
ATTENTION = READY | {"blocked"}
SAID = 300
STUCK_AFTER = 180
WAITING_ON_SEAN = 1800


def transitions(before: dict[str, str], after: dict[str, str]) -> list[tuple[str, str, str | None]]:
    events = []
    for name, status in after.items():
        prev = before.get(name)
        if status != prev and (status in ATTENTION or status == "reaped") and not (prev in READY and status in READY):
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
        return fmt(**who, status="reaped", note=f"exited for idling; `coord tell {name} ...` resumes it")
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
        elif pane in open_panes and e.get("session") and e.get("kind", "claude") == "claude":
            # The pane is still there but Claude exited: the idle reaper ended it, and `tell` resumes it.
            states[name] = "reaped"
    return states, {name: e["pane_id"] for name, e in effort.roster.items()}, herdr.space_names(snap)


def seen(effort: Effort, key: str) -> dict[str, str]:
    path = effort.dir / "watch.json"
    return json.loads(path.read_text()).get(key, {}) if path.exists() else {}


def remember(effort: Effort, key: str, states: dict[str, str]) -> None:
    path = effort.dir / "watch.json"
    data = json.loads(path.read_text()) if path.exists() else {}
    path.write_text(json.dumps({**data, key: states}, indent=2) + "\n")


def roster_step(effort: Effort, before: dict[str, str], carried: set[str] = frozenset()) -> dict[str, str]:
    for pane, texts in agents.flush_all().items():
        for text in texts:
            print(fmt(delivered=pane, text=text[:120]), flush=True)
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


def run(effort: Effort, interval: float) -> None:
    # Start from what the last watcher emitted, so a restart prints only real changes plus anything still blocked.
    before, carried = resume(effort)
    while True:
        heartbeat.beat(f"watch-{effort.slug}")
        try:
            before = roster_step(effort, before, carried)
            carried = set()
        except (herdr.HerdrError, agents.AgentError) as e:
            print(fmt(error=str(e)), flush=True)
            time.sleep(interval * 5)
            continue
        time.sleep(interval)


def coordinator_stuck_lines(own: Effort, states: dict[str, str], spaces: dict[str, str]) -> list[str]:
    # A coordinator blocked on its own question is waiting for Sean, not stuck: say so once, at WAITING_ON_SEAN.
    at = time.time()
    track, due = stuck_due(seen(own, "coordinators_stuck"), states, at)
    due = dict(due)
    lines = []
    for slug, t in track.items():
        minutes = int((at - t["since"]) // 60)
        sean_due = not t.get("told_sean") and at >= t["since"] + WAITING_ON_SEAN
        if slug not in due and not sean_due:
            continue
        try:
            fields = blocked_fields(agents.brief(Effort(slug).settings.get("coordinator_pane"), SAID, context=False))
        except (herdr.HerdrError, agents.AgentError):
            fields = {"need": "unknown"}
        space = {"space": spaces[slug]} if slug in spaces else {}
        if fields["need"] in ("question", "review"):
            if sean_due:
                t["told_sean"] = True
                lines.append(fmt(effort=slug, **space, coordinator="blocked", waiting="sean", minutes=minutes, **fields))
        elif slug in due:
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
            requested = {"requested": "yes"} if state == "stopped" and Effort(slug).dir.is_dir() and Effort(slug).settings.get("stopped") else {}
            lines.append(fmt(effort=slug, **space, coordinator=state, was=prev, **requested))
    return lines


def stalled_lines(own: Effort) -> list[str]:
    # Every Effort ends done or abandoned; one that has gone quiet is reported once per quiet spell so the Overwatcher pushes it.
    from coordinator import hook

    if hook.PAUSED.exists():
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
    # Each Throttle event once: new lines past the offset this Watcher last read, never a replay of old ones.
    from coordinator import limits

    path = limits.STATE / "events.jsonl"
    if not path.exists():
        # Nothing has happened yet, so every event from here on is new.
        remember(own, "throttle", {"offset": 0})
        return []
    size = path.stat().st_size
    offset = seen(own, "throttle").get("offset")
    if offset is None or offset > size:
        remember(own, "throttle", {"offset": size})
        return []
    with path.open("rb") as f:
        f.seek(offset)
        chunk = f.read()
    complete = chunk[: chunk.rfind(b"\n") + 1]
    remember(own, "throttle", {"offset": offset + len(complete)})
    lines = []
    for raw in complete.decode(errors="replace").splitlines():
        try:
            e = json.loads(raw)
        except ValueError:
            continue
        lines.append(fmt(throttle=e["event"], text=e["text"]))
    return lines


def overwatch_step(own: Effort, before: dict[str, str], roster_before: dict[str, str], roster_carried: set[str]) -> tuple[dict[str, str], dict[str, str]]:
    after, spaces = coordinator_snapshot()
    roster_after = roster_step(own, roster_before, roster_carried)
    for line in coordinator_lines(before, after, spaces) + coordinator_stuck_lines(own, after, spaces) + stalled_lines(own) + stale_hold_lines(own) + throttle_lines(own):
        print(line, flush=True)
    remember(own, "coordinators", after)
    return after, roster_after


def run_overwatch(interval: float) -> None:
    own = Effort.overwatch()
    before = seen(own, "coordinators")
    roster_before, roster_carried = resume(own)
    while True:
        heartbeat.beat("overwatch")
        try:
            before, roster_before = overwatch_step(own, before, roster_before, roster_carried)
            roster_carried = set()
        except (herdr.HerdrError, agents.AgentError) as e:
            print(fmt(error=str(e)), flush=True)
            time.sleep(interval * 5)
            continue
        time.sleep(interval)
