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


def describe(effort: Effort, name: str, pane: str, status: str) -> str:
    if status == "gone":
        return fmt(agent=name, status="gone")
    b = agents.brief(pane, SAID)
    need = b.get("need")
    if need in ("permission", "trust") and effort.settings.get("auto_approve", True):
        try:
            result = agents.approve(pane)
            effort.log("approved", agent=name, **result)
            return fmt(agent=name, approved=" | ".join([result["approved"], *result["detail"]])[:200])
        except agents.AgentError as e:
            return fmt(agent=name, status="blocked", need=need, error=str(e))
    if need == "question":
        opts = " | ".join(b["options"])
        return fmt(agent=name, status="blocked", need="question", q=b["question"], options=opts)
    if status == "blocked":
        return fmt(agent=name, status="blocked", need="unknown")
    return fmt(agent=name, status=status, said=" ".join(b["said"].split())[:SAID])


def roster_snapshot(effort: Effort) -> tuple[dict[str, str], dict[str, str]]:
    live = {a["pane_id"]: a["agent_status"] for a in herdr.agents()}
    panes = {name: e["pane_id"] for name, e in effort.roster.items()}
    return {n: live[p] for n, p in panes.items() if p in live}, panes


def roster_step(effort: Effort, before: dict[str, str]) -> dict[str, str]:
    after, panes = roster_snapshot(effort)
    for name, status, _ in transitions(before, after):
        line = describe(effort, name, panes.get(name, name), status)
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


def coordinator_snapshot() -> dict[str, str]:
    live = {a["pane_id"]: a["agent_status"] for a in herdr.agents()}
    states = {}
    for slug in Effort.all():
        pane = Effort(slug).settings.get("coordinator_pane")
        states[slug] = "running" if live.get(pane) in ("idle", "done", "working", "unknown") else live.get(pane, "stopped")
    return states


def run_overwatch(interval: float) -> None:
    own = Effort.overwatch()
    before: dict[str, str] = {}
    roster_before: dict[str, str] = {}
    while True:
        try:
            after = coordinator_snapshot()
            roster_before = roster_step(own, roster_before)
        except (herdr.HerdrError, agents.AgentError) as e:
            print(fmt(error=str(e)), flush=True)
            time.sleep(interval * 5)
            continue
        for slug, state in after.items():
            if state != before.get(slug):
                print(fmt(effort=slug, coordinator=state, was=before.get(slug, "new")), flush=True)
        before = after
        time.sleep(interval)
