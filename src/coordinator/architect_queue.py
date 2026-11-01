"""The Architect Queue: Architect work waiting on the bus, each item run by one fresh Architect when no meeting holds the Slot.

Two kinds of work wait here. A Plan review enters when a Planner sends the Architect a message (`send`, the one path), one
item per Plan while it waits or runs. Diagram debt is never copied in: open debt (diagram.py owns it) no run has covered
yet is one item, built when asked. The `architect` server job takes the next item whenever the Slot is free and starts it
through architect.start, the one way an Architect starts; a running item is done once the Architect leaves its Lifecycle.
The Slot held with no running item is a meeting with Sean, so the queue waits for it to end. Sean asks for a meeting from
the Web Page (`architect.meeting`): a running review is put back to wait, and the queue takes nothing while the meeting
starts. A Planner's messages belong to its review, so they wait with it, unseen and unwoken, until it runs.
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
    """The review of the sending Planner's Plan its message belongs to, queued unless one waits or runs for it already;
    None for any other sender."""
    if sender.get("role") != "planner":
        return None
    plan = sender.get("effort", "").removeprefix("plan:")
    q = queued(state)
    if found := next((i for i in q["items"] if i["kind"] == "plan" and i["plan"] == plan and i["state"] in ("waiting", "running")), None):
        return found
    return add(q, kind="plan", plan=plan, planner=sender["id"])


def standin(agent_id: str) -> dict | None:
    """The Architect as work sent to it is routed before any Architect ever ran, so a Plan can queue with no record yet."""
    from coordinator.effort import ARCHITECT_TOKEN
    return {"id": AGENT, "role": AGENT, "effort": ARCHITECT_TOKEN} if agent_id == AGENT else None


def waits(state: dict, message: dict) -> bool:
    """Whether a message waits with its review: sent for a Plan review that has not started, so no Architect sees it yet."""
    return bool(message.get("review")) and any(i["id"] == message["review"] and i["state"] == "waiting" for i in items(state))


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
        # Its next run starts from nothing, so what its Planner sent is new to it again.
        for m in state.get("inbox", {}).get(AGENT, []):
            if m.get("review") == item["id"]:
                m.pop("read", None)


def paused(state: dict) -> str | None:
    """Why Sean's pause or stop keeps Architect work from starting (the whole system, or the Architect page), or None."""
    from coordinator import holds
    from coordinator.effort import ARCHITECT_TOKEN
    return holds.held(state, {"id": AGENT, "role": AGENT, "effort": ARCHITECT_TOKEN})


# How long a meeting Sean asked for keeps the queue waiting while it starts; past it, a start that never finished frees it.
MEETING_SECONDS = 300


def starting(state: dict) -> bool:
    """Whether a meeting Sean asked for is still starting, so the queue takes nothing meanwhile."""
    from datetime import datetime, timezone
    at = queued(state).get("meeting") if "architect_queue" in state else None
    return bool(at) and (datetime.now(timezone.utc) - datetime.fromisoformat(at)).total_seconds() < MEETING_SECONDS


def mode(state: dict, panes: list[str]) -> str:
    # A review the Architect turned into a meeting (`architect.call_meeting`) is a meeting, though its item still runs.
    held = holding(state, AGENT, panes)
    item = running(state)
    return "starting" if starting(state) else "review" if item and held and not item.get("meeting") else "meeting" if held else "off"


@op("architect.queue", writes=False)
def _queue(state, caller, panes=None):
    """What the Architect is doing (starting a meeting, meeting, review, or off), the item running (also in a meeting a review
    became, which carries its `meeting`), and the work waiting."""
    now = mode(state, panes or [])
    return {"mode": now, "running": running(state) if now in ("review", "meeting") else None, "waiting": waiting(state)}


@op("architect.call_meeting")
def _call_meeting(state, caller, issue, panes=None):
    """The running review becomes a meeting with Sean about issue: same Session, same item, same Slot, so the queue still takes
    nothing and the quiet-meeting job now applies. Only from a review that started, once; run by the server as the Architect's
    tool (architect.call_meeting), which checks who asks."""
    if caller:
        raise Refused("only the architect_call_meeting tool turns a review into a meeting")
    if why := paused(state):
        raise Refused(f"no meeting starts: {why}")
    item = running(state)
    now = mode(state, panes or [])
    if now != "review" or not item.get("started"):
        raise Refused(f"only a running review becomes a meeting; the Architect is {'already in a meeting' if now == 'meeting' else now}")
    item["meeting"] = {"issue": issue, "at": stamp()}
    return item


@op("architect.meeting")
def _meeting(state, caller, interrupt=False, panes=None):
    """Sean asks for a meeting: `start` when the Slot is free (with the review `pane` to end first when one was interrupted),
    else `on` (a meeting runs), `starting` (one is on its way), or `review` (one runs; ask again with interrupt to put it back)."""
    if caller:
        raise Refused("only Sean's Web Page starts a meeting with the Architect")
    if why := paused(state):
        raise Refused(f"no meeting starts: {why}")
    now = mode(state, panes or [])
    if now in ("starting", "meeting"):
        return {"meeting": "starting" if now == "starting" else "on"}
    item = running(state)
    if now == "review" and not interrupt:
        return {"meeting": "review", "review": item}
    found = {"meeting": "start"}
    if item:
        put_back(state, item, "interrupted for a meeting with Sean")
        found.update(interrupted=item["id"], pane=state.get("agents", {}).get(AGENT, {}).get("pane"))
    queued(state)["meeting"] = stamp()
    return found


@op("architect.met")
def _met(state, caller):
    """The meeting Sean asked for has started, or failed to: the queue goes back to its work once the Slot is free."""
    if caller:
        raise Refused("only Sean's Web Page starts a meeting with the Architect")
    queued(state).pop("meeting", None)
    return {"meeting": "settled"}


@op("architect.next")
def _next(state, caller, panes=None):
    """Settle the running item, then take the next one when the Slot is free; None while it is held or nothing waits."""
    if caller:
        raise Refused("only the server's architect job takes Architect work")
    panes = panes or []
    settle(state, panes)
    if running(state) or holding(state, AGENT, panes) or paused(state) or starting(state):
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
