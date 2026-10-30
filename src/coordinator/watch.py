import sys
import time

from coordinator import herdr
from coordinator.effort import Effort

READY = {"idle", "done"}
ATTENTION = READY | {"blocked"}


def transitions(before: dict[str, str], after: dict[str, str]) -> list[str]:
    events = []
    for name, status in after.items():
        prev = before.get(name)
        if status != prev and status in ATTENTION and not (prev in READY and status in READY):
            events.append(f"agent={name} status={status} was={prev or 'new'}")
    for name in before.keys() - after.keys():
        events.append(f"agent={name} status=gone was={before[name]}")
    return events


def snapshot(effort: Effort) -> dict[str, str]:
    live = {a["pane_id"]: a["agent_status"] for a in herdr.agents()}
    return {name: live[e["pane_id"]] for name, e in effort.roster.items() if e.get("pane_id") in live}


def run(effort: Effort, interval: float) -> None:
    before: dict[str, str] = {}
    while True:
        try:
            after = snapshot(effort)
        except herdr.HerdrError as e:
            print(f"herdr error: {e}", flush=True)
            time.sleep(interval * 5)
            continue
        for line in transitions(before, after):
            print(line, flush=True)
            effort.log("watch", line=line)
        before = after
        time.sleep(interval)


if __name__ == "__main__":
    run(Effort.current(), float(sys.argv[1]) if len(sys.argv) > 1 else 3)
