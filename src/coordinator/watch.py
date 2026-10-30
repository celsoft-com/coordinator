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


def roster_step(effort: Effort, before: dict[str, str]) -> dict[str, str]:
    for pane, texts in agents.flush_all().items():
        for text in texts:
            print(fmt(delivered=pane, text=text[:120]), flush=True)
    after, panes, spaces = roster_snapshot(effort)
    for name, status, _ in transitions(before, after):
        pane = panes.get(name, name)
        line = describe(effort, name, pane, status, spaces.get(pane))
        print(line, flush=True)
        effort.log("watch", line=line)
    return after


def run(effort: Effort, interval: float) -> None:
    before: dict[str, str] = {}
    while True:
        try:
            before = roster_step(effort, before)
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


def run_overwatch(interval: float) -> None:
    own = Effort.overwatch()
    before: dict[str, str] = {}
    roster_before: dict[str, str] = {}
    while True:
        try:
            after, spaces = coordinator_snapshot()
            roster_before = roster_step(own, roster_before)
        except (herdr.HerdrError, agents.AgentError) as e:
            print(fmt(error=str(e)), flush=True)
            time.sleep(interval * 5)
            continue
        for slug, state in after.items():
            if state != before.get(slug):
                space = {"space": spaces[slug]} if slug in spaces else {}
                print(fmt(effort=slug, **space, coordinator=state, was=before.get(slug, "new")), flush=True)
        before = after
        time.sleep(interval)
