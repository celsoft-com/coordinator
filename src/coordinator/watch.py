import json
import time

from coordinator import agents, herdr
from coordinator.effort import Effort

READY = {"idle", "done"}
ATTENTION = READY | {"blocked"}
SAID = 300


def transitions(before: dict[str, str], after: dict[str, str]) -> list[tuple[str, str, str | None]]:
    events = []
    for name, status in after.items():
        prev = before.get(name)
        if status != prev and status in ATTENTION and not (prev in READY and status in READY):
            events.append((name, status, prev))
    for name in before.keys() - after.keys():
        events.append((name, "gone", before[name]))
    return events


def fmt(**fields) -> str:
    return " ".join(f"{k}={json.dumps(v, ensure_ascii=False) if isinstance(v, (str, list)) and (' ' in str(v) or not v) else v}" for k, v in fields.items())


def describe(effort: Effort, name: str, pane: str, status: str, space: str | None = None) -> str:
    who = {"agent": name, **({"space": space} if space else {})}
    if status == "gone":
        return fmt(**who, status="gone")
    b = agents.brief(pane, SAID, context=False)
    need = b.get("need")
    if need in ("permission", "trust") and effort.settings.get("auto_approve", True):
        try:
            result = agents.approve(pane)
            effort.log("approved", agent=name, **result)
            return fmt(**who, approved=" | ".join([result["approved"], *result["detail"]])[:200])
        except agents.AgentError as e:
            return fmt(**who, status="blocked", need=need, error=str(e))
    if need == "question":
        opts = " | ".join(b["options"])
        return fmt(**who, status="blocked", need="question", q=b["question"], options=opts)
    if status == "blocked":
        return fmt(**who, status="blocked", need="unknown")
    return fmt(**who, status=status, said=" ".join(b["said"].split())[:SAID])


def roster_snapshot(effort: Effort) -> tuple[dict[str, str], dict[str, str], dict[str, str]]:
    snap = herdr.snapshot()
    live = {a["pane_id"]: a["agent_status"] for a in snap["agents"]}
    panes = {name: e["pane_id"] for name, e in effort.roster.items()}
    return {n: live[p] for n, p in panes.items() if p in live}, panes, herdr.space_names(snap)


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
    for name, status, prev in events:
        pane = panes.get(name, name)
        line = describe(effort, name, pane, status, spaces.get(pane)) + (" carried=yes" if prev == status else "")
        print(line, flush=True)
        effort.log("watch", line=line)
    remember(effort, "agents", after)
    return after


def resume(effort: Effort) -> tuple[dict[str, str], set[str]]:
    roster = effort.roster
    before = {n: s for n, s in seen(effort, "agents").items() if n in roster}
    return before, {n for n, s in before.items() if s == "blocked"}


def run(effort: Effort, interval: float) -> None:
    # Start from what the last watcher emitted, so a restart prints only real changes plus anything still blocked.
    before, carried = resume(effort)
    while True:
        try:
            before = roster_step(effort, before, carried)
            carried = set()
        except (herdr.HerdrError, agents.AgentError) as e:
            print(fmt(error=str(e)), flush=True)
            time.sleep(interval * 5)
            continue
        time.sleep(interval)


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


def coordinator_lines(before: dict[str, str], after: dict[str, str], spaces: dict[str, str], carried: set[str]) -> list[str]:
    lines = []
    for slug, state in after.items():
        again = slug in carried and state == "blocked" == before.get(slug)
        if state != before.get(slug) or again:
            space = {"space": spaces[slug]} if slug in spaces else {}
            lines.append(fmt(effort=slug, **space, coordinator=state, was=before.get(slug, "new"), **({"carried": "yes"} if again else {})))
    return lines


def overwatch_step(own: Effort, before: dict[str, str], roster_before: dict[str, str], carried: set[str], roster_carried: set[str]) -> tuple[dict[str, str], dict[str, str]]:
    after, spaces = coordinator_snapshot()
    roster_after = roster_step(own, roster_before, roster_carried)
    for line in coordinator_lines(before, after, spaces, carried):
        print(line, flush=True)
    remember(own, "coordinators", after)
    return after, roster_after


def run_overwatch(interval: float) -> None:
    own = Effort.overwatch()
    before = seen(own, "coordinators")
    carried = {slug for slug, s in before.items() if s == "blocked"}
    roster_before, roster_carried = resume(own)
    while True:
        try:
            before, roster_before = overwatch_step(own, before, roster_before, carried, roster_carried)
            carried, roster_carried = set(), set()
        except (herdr.HerdrError, agents.AgentError) as e:
            print(fmt(error=str(e)), flush=True)
            time.sleep(interval * 5)
            continue
        time.sleep(interval)
