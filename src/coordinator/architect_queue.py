"""The Architect Queue: Architect work waiting on the bus, each item run by one fresh Architect when no meeting holds the Slot.

Two kinds of work wait here. A Plan review enters when a Planner sends the Architect a message (`send`, the one path), one
item per Plan while it waits or runs. Diagram debt is never copied in: open debt (diagram.py owns it) no run has covered
yet is one item, built when asked. The `architect` server job takes the next item whenever the Slot is free and starts it
through architect.start, the one way an Architect starts; a running item is done once the Architect leaves its Lifecycle.
The Slot held with no running item is a meeting with Sean, so the queue waits for it to end.
"""
from coordinator.bus import Refused, op
from coordinator.lifecycle import holding

AGENT = "architect"
# Seconds between looks at the queue: the server job's interval.
INTERVAL_SECONDS = 15
# Finished items kept for the record; waiting and running ones always stay.
KEPT = 50


def stamp() -> str:
    from coordinator.effort import now
    return now()


def queued(state: dict) -> dict:
    return state.setdefault("architect_queue", {"ids": 0, "items": []})


def items(state: dict) -> list[dict]:
    # Read without creating the queue, so the read op leaves state as it was.
    return (state.get("architect_queue") or {}).get("items", [])


def reaches(agent: dict) -> bool:
    """Whether work sent to this agent waits for it when it is not running: the Architect is started for its work."""
    return agent.get("role") == AGENT


def enqueue(state: dict, sender: dict) -> dict | None:
    """Queue a review of the sending Planner's Plan, unless one waits or runs for it already; None for any other sender."""
    if sender.get("role") != "planner":
        return None
    plan = sender.get("effort", "").removeprefix("plan:")
    q = queued(state)
    if any(i["kind"] == "plan" and i["plan"] == plan and i["state"] in ("waiting", "running") for i in q["items"]):
        return None
    return add(q, kind="plan", plan=plan, planner=sender["id"])


def add(q: dict, **item) -> dict:
    q["ids"] += 1
    entry = {"id": f"w{q['ids']}", "at": stamp(), "state": "waiting", **item}
    q["items"].append(entry)
    done = [i for i in q["items"] if i["state"] == "done"]
    for i in done[:-KEPT] if len(done) > KEPT else []:
        q["items"].remove(i)
    return entry


def debt_waiting(state: dict) -> list[str]:
    """Open diagram debt no run has covered yet."""
    covered = {d for i in items(state) if i["kind"] == "debt" for d in i["debts"]}
    return [d["id"] for d in state.get("diagram_debt", []) if not d.get("cleared") and d["id"] not in covered]


def waiting(state: dict) -> list[dict]:
    """The work waiting, in the order it runs: Plan reviews oldest first, then the diagram debt."""
    found = [i for i in items(state) if i["state"] == "waiting"]
    if debts := debt_waiting(state):
        found.append({"id": "debt", "kind": "debt", "debts": debts, "state": "waiting"})
    return found


def running(state: dict) -> dict | None:
    return next((i for i in items(state) if i["state"] == "running"), None)


def settle(state: dict, panes: list[str]) -> None:
    """Close the running item once the Architect it started has left its Lifecycle and its pane."""
    item = running(state)
    agent = state.get("agents", {}).get(AGENT, {})
    if not item or (item.get("started") and holding(state, AGENT, panes)):
        return
    if not item.get("started"):
        # Taken but never started (the server stopped in between): it waits again.
        put_back(state, item, "its start never finished")
        return
    item.update(state="done", ended=stamp(), why=agent.get("lifecycle", ""))
    still = [d for d in item.get("debts", []) if d in {x["id"] for x in state.get("diagram_debt", []) if not x.get("cleared")}]
    if still:
        from coordinator import failures
        failures.raise_failure(state, AGENT, "debt-open", f"The Architect run {item['id']} for diagram debt ended with {', '.join(still)} still open; "
                               f"it is not run again by itself. Start one with `coord architect start` or clear it with diagram_clear.")


def put_back(state: dict, item: dict, why: str) -> None:
    if item["kind"] == "debt":
        # Debt is never stored here: dropping the run uncovers its debt, so it waits again.
        queued(state)["items"].remove(item)
    else:
        item.update(state="waiting", why=why)
        item.pop("started", None)


def paused(state: dict) -> str | None:
    """Why Sean's pause or stop keeps Architect work from starting (the whole system, or the Architect page), or None."""
    from coordinator import holds
    from coordinator.effort import ARCHITECT_TOKEN
    return holds.held(state, {"id": AGENT, "role": AGENT, "effort": ARCHITECT_TOKEN})


@op("architect.queue", writes=False)
def _queue(state, caller, panes=None):
    """What the Architect is doing (meeting, review, or off), the item running, and the work waiting."""
    item = running(state)
    held = holding(state, AGENT, panes or [])
    mode = "review" if item and held else "meeting" if held else "off"
    return {"mode": mode, "running": item if mode == "review" else None, "waiting": waiting(state)}


@op("architect.next")
def _next(state, caller, panes=None):
    """Settle the running item, then take the next one when the Slot is free; None while it is held or nothing waits."""
    if caller:
        raise Refused("only the server's architect job takes Architect work")
    panes = panes or []
    settle(state, panes)
    if running(state) or holding(state, AGENT, panes) or paused(state):
        return None
    if not (ready := waiting(state)):
        return None
    item = ready[0]
    if item["id"] == "debt":
        item = add(queued(state), kind="debt", debts=item["debts"])
    item.update(state="running", taken=stamp())
    return item


@op("architect.started")
def _started(state, caller, id, session=None, why=""):
    """Record that the item's Architect started (its Session), or put the item back with why it did not."""
    if caller:
        raise Refused("only the server's architect job records an Architect start")
    item = next((i for i in queued(state)["items"] if i["id"] == id and i["state"] == "running"), None)
    if not item:
        raise Refused(f"no running Architect work {id}")
    if session:
        item.update(started=stamp(), session=session)
    else:
        put_back(state, item, why)
    return item


def task(item: dict) -> str:
    """The Task a fresh Architect starts with for one item."""
    if item["kind"] == "plan":
        return (f"Plan review ({item['id']}): judge Plan {item['plan']} (tmp/plans/{item['plan']}/plan.json) against the Design Document "
                f"for its Planner, {item['planner']}. Read your Inbox (mcp__bus__inbox) for what it sent, go back and forth with it "
                f"through mcp__bus__send, save any design change with architect save, and once the review is done end your Session with mcp__bus__architect_end.")
    return (f"Diagram debt ({item['id']}): {', '.join(item['debts'])} open. List them with mcp__bus__diagram_debt, update DESIGN.md and "
            f"its diagram to show what landed and run architect save, or confirm a landing needs no change with mcp__bus__diagram_clear; "
            f"then end your Session with mcp__bus__architect_end.")


def step() -> dict | None:
    """One look at the queue, as the server job: start the next item in a fresh Architect when the Slot is free."""
    from coordinator import architect, bus, setup
    item = bus.call("architect.next", panes=setup.running(AGENT))
    if not item:
        return None
    try:
        started = architect.start(task=task(item))
    except (Exception, SystemExit) as e:
        bus.call("architect.started", id=item["id"], why=f"{type(e).__name__}: {e}"[:300])
        raise
    if started.get("architect") != "started":
        # One already in its pane that the bus did not count: it holds the Slot, so the item waits.
        bus.call("architect.started", id=item["id"], why="an Architect was already running")
        return None
    return bus.call("architect.started", id=item["id"], session=started["session"])
