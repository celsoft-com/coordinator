"""The Architect Queue: Architect work waiting on the bus, each item run by one fresh Architect when no meeting holds the Slot.

Every message to the Architect passes `admit` (routing.deliver calls it), so this module is the one path in. Only real work
starts a run (DESIGN.md gap 15): a Planner's message belongs to the review of its Plan, a design question sent with
`architect_ask` (type `question`) to one item per sender, and a reply to someone the running Architect asked joins its run.
Every other message (a plain send, a receipt, a thank-you, a late reply) joins its sender's item already waiting or running,
else is filed: it starts nothing and rides as context with the next run that starts for real work. Diagram debt is never copied in: open debt (diagram.py owns it) no run
has covered yet is one item, built when asked. Only Sean's own input, its brief, and its own Decisions and Failures reach
whatever Architect runs, so a meeting with Sean never gets queue work (DESIGN.md gap 14). The `architect` server job takes
the next item whenever the Slot is free and starts it through architect.start without Remote Control, so a queue run is never
opened to Sean; a running item is done once the Architect leaves its Lifecycle. The Slot held with no running item is a
meeting with Sean, so the queue waits for it to end. Sean asks for a meeting from the Web Page (`architect.meeting`): a
running review is put back to wait, and the queue takes nothing while the meeting starts. Messages belong to their item, so
they wait with it, unseen and unwoken, until it runs.
"""
from coordinator.bus import Refused, node, op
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


def admit(state: dict, message: dict) -> dict | None:
    """What becomes of a message to the Architect: delivered as it is (Sean's own input, its brief, its own Decisions and
    Failures), tied to the queue item it belongs to (anything an agent or the system sends), or None when no Architect needs it
    (a landing's re-read notice with no review running, since every Architect starts fresh from the landed files)."""
    if message.get("from") == "sean" or message.get("type") in OWN:
        return message
    if message.get("type") == "files":
        return message if reviewing(state) else None
    return {**message, "review": item_for(state, message.get("from") or "system", message.get("type") == QUESTION)["id"]}


# Message types that reach whatever Architect runs, a meeting included: its brief and Task, and what is about its own work.
OWN = ("brief", "decision", "failure", "dialog")
# The message type only architect_ask sends (routing.ask): a design question, which starts a run of its own.
QUESTION = "question"


def item_for(state: dict, sender: str, question: bool = False) -> dict:
    """The item a sender's message belongs to: the running item when the running Architect asked the sender, a Planner's Plan
    review, the sender's item already waiting or running, a new item for a question, else the sender's filed item."""
    q = queued(state)
    live = [i for i in q["items"] if i["state"] in ("waiting", "running")]
    if (now := running(state)) and sender in now.get("asked", []):
        return now
    rec = state.get("agents", {}).get(sender, {})
    if rec.get("role") == "planner":
        plan = rec.get("effort", "").removeprefix("plan:")
        return next((i for i in live if i["kind"] == "plan" and i["plan"] == plan), None) or add(q, kind="plan", plan=plan, planner=sender)
    if mine := next((i for i in live if i["kind"] == "message" and i["sender"] == sender), None):
        return mine
    if question:
        return add(q, kind="message", sender=sender)
    return next((i for i in filed(state) if i["sender"] == sender), None) or add(q, kind="message", sender=sender, state="filed")


def filed(state: dict) -> list[dict]:
    """Messages that started no run, one item per sender, oldest first: they ride with the next run that starts."""
    return [i for i in items(state) if i["state"] == "filed"]


def ride(state: dict, item: dict) -> None:
    """Every filed item rides with item, the run about to start: its messages become that run's, read as context."""
    if not (riders := filed(state)):
        return
    ids = {i["id"]: i for i in riders}
    for m in state.get("inbox", {}).get(AGENT, []):
        if m.get("review") in ids:
            m["review"] = item["id"]
    for i in riders:
        i.update(state="rode", on=item["id"], ended=stamp())
    item["rides"] = [{"id": i["id"], "sender": i["sender"]} for i in riders]


def asked(state: dict, to: str) -> None:
    """The running Architect sent to an agent, so that agent's reply joins its run rather than waiting for the next."""
    if (now := running(state)) and to not in now.setdefault("asked", []):
        now["asked"].append(to)


def reviewing(state: dict) -> bool:
    """Whether queue work, not a meeting, holds the Architect: an item runs and no meeting was called on it."""
    now = running(state)
    return bool(now and not now.get("meeting"))


def opens(state: dict, pane: str, text: str) -> str | None:
    """Why Session control may not be queued for a pane: Remote Control turned on for a queue run, which only
    architect.call_meeting may do once it has made the run a meeting; None when it may."""
    if not text.startswith("/remote-control") or state.get("agents", {}).get(AGENT, {}).get("pane") != pane:
        return None
    return "a queue run of the Architect is never opened to Sean; only architect_call_meeting turns one into a meeting" if reviewing(state) else None


def describe(item: dict) -> str:
    """One item as the Architect page and its Decisions name it."""
    if item["kind"] == "plan":
        return f"Plan {item['plan']} for {item['planner']}"
    if item["kind"] == "message":
        return f"{'Filed from' if item['state'] == 'filed' else 'Messages from'} {item['sender']}"
    return f"Diagram debt {', '.join(item['debts'])}"


def standin(agent_id: str) -> dict | None:
    """The Architect as work sent to it is routed before any Architect ever ran, so a Plan can queue with no record yet."""
    from coordinator.effort import ARCHITECT_TOKEN
    return {"id": AGENT, "role": AGENT, "effort": ARCHITECT_TOKEN} if agent_id == AGENT else None


def waits(state: dict, message: dict) -> bool:
    """Whether a message waits with its item: sent for queue work that has not started, or filed, so no Architect sees it yet."""
    return bool(message.get("review")) and any(i["id"] == message["review"] and i["state"] in ("waiting", "filed") for i in items(state))


def add(q: dict, **item) -> dict:
    q["ids"] += 1
    entry = {"id": f"w{q['ids']}", "at": stamp(), "state": "waiting", **item}
    q["items"].append(entry)
    done = [i for i in q["items"] if i["state"] in ("done", "rode")]
    for i in done[:-KEPT] if len(done) > KEPT else []:
        q["items"].remove(i)
    return entry


def debt_waiting(state: dict) -> list[str]:
    """Open diagram debt no run has covered yet."""
    covered = {d for i in items(state) if i["kind"] == "debt" for d in i["debts"]}
    return [d["id"] for d in state.get("diagram_debt", []) if not d.get("cleared") and d["id"] not in covered]


def waiting(state: dict) -> list[dict]:
    """The work waiting, in the order it runs: Plan reviews and agents' messages oldest first, then the diagram debt."""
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
                               f"it is not run again by itself. Queue a run for it with architect_start naming the debt, or clear it with diagram_clear.")


def put_back(state: dict, item: dict, why: str) -> None:
    if item["kind"] == "debt":
        # Debt is never stored here: dropping the run uncovers its debt, so it waits again.
        queued(state)["items"].remove(item)
    else:
        item.update(state="waiting", why=why)
        item.pop("started", None)
        item.pop("asked", None)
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
    became, which carries its `meeting`), the work waiting, and the messages filed to ride with the next run."""
    now = mode(state, panes or [])
    return {"mode": now, "running": running(state) if now in ("review", "meeting") else None, "waiting": waiting(state), "filed": filed(state)}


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
    """Sean asks for a meeting (his button, or the Overwatcher for him): `start` when the Slot is free (with the review `pane` to end first when one was interrupted),
    else `on` (a meeting runs), `starting` (one is on its way), or `review` (one runs; ask again with interrupt to put it back)."""
    if caller and caller["role"] != "overwatch":
        raise Refused("only Sean's Web Page or the Overwatcher (architect_meet) starts a meeting with the Architect")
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
    if caller and caller["role"] != "overwatch":
        raise Refused("only Sean's Web Page or the Overwatcher (architect_meet) starts a meeting with the Architect")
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
    ride(state, item)
    return item


@op("architect.requeue")
def _requeue(state, caller, why):
    """The running item waits again, as when the whole system restarts: its Architect ended with it, and a fresh one takes it
    up from the queue rather than being brought back."""
    if caller and caller["role"] != "overwatch":
        raise Refused("only the system or the Overwatcher puts Architect work back in the queue")
    if item := running(state):
        put_back(state, item, why)
    return {"requeued": item["id"] if item else None}


@op("architect.queue_drop")
def _drop(state, caller, id, why):
    """The Overwatcher removes an item waiting or filed, never a running one (DESIGN.md gap 15): its messages are marked read
    as dropped, so no Architect ever sees them, any reply their sender waits for is closed, the sender is told, and the
    Architect page's Journal logs it."""
    if caller and caller["role"] != "overwatch":
        raise Refused("only the Overwatcher drops Architect Queue work")
    if id == "debt":
        raise Refused("diagram debt is not stored in the queue; clear it with diagram_clear")
    item = next((i for i in items(state) if i["id"] == id), None)
    if not item:
        raise Refused(f"no Architect Queue item {id}")
    if item["state"] not in ("waiting", "filed"):
        raise Refused(f"only waiting or filed work is dropped; {id} is {item['state']}")
    queued(state)["items"].remove(item)
    at, note = stamp(), f"dropped from the Architect Queue: {why}"
    gone = [m for m in state.get("inbox", {}).get(AGENT, []) if m.get("review") == id]
    for m in gone:
        m.update(read=m.get("read") or at, dropped=note)
        if e := state.get("expected", {}).get(str(m["id"])):
            e.update(open=False, dropped=note)
    page = node(state, ["architect"], create=True)
    page.setdefault("journal", []).append({"at": at, "event": "queue-dropped", "id": id, "item": describe(item), "why": why,
                                           "by": (caller or {}).get("id") or "system", "messages": len(gone)})
    senders = {m["from"] for m in gone} - {"system", "sean"}
    from coordinator import routing
    for sender in sorted(s for s in senders if s in state.get("agents", {})):
        try:
            routing.post(state, None, sender, f"The Overwatcher dropped your work for the Architect ({describe(item)}, {id}) from its queue, "
                                              f"so no Architect will read it: {why}")
        except Refused:
            # A sender paused or stopped is not routed to; the drop stands and the Journal keeps it.
            pass
    return {"dropped": id, "item": describe(item), "messages": len(gone), "told": sorted(senders)}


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


QUEUE_RUN = ("Remote Control is off and Sean is not here: no one reads your chat, so what you settle reaches him only as bus state "
             "(a saved Design Document, your Status Report, a Decision). ")


def task(item: dict) -> str:
    """The Task a fresh Architect starts with for one item, naming the filed messages that ride with it."""
    rides = item.get("rides") or []
    return work(item) + (f" Filed messages ride with this run ({', '.join(r['sender'] for r in rides)}): they started no run of their own, "
                         f"so read them in your Inbox as context and answer one only when your work needs it." if rides else "")


def work(item: dict) -> str:
    if item["kind"] == "plan":
        return (f"Plan review ({item['id']}): judge Plan {item['plan']} (tmp/plans/{item['plan']}/plan.json) against the Design Document "
                f"for its Planner, {item['planner']}. {QUEUE_RUN}Read your Inbox (mcp__bus__inbox) for what it sent, go back and forth with it "
                f"through mcp__bus__send, save any design change with architect save, record your verdict on the Plan as it stands with "
                f"mcp__bus__plan_review (accepted, or changes with why; handoff and route refuse it until accepted), and once the review is "
                f"done end your Session with mcp__bus__architect_end.")
    if item["kind"] == "message":
        return (f"Messages ({item['id']}) from {item['sender']}. {QUEUE_RUN}Read your Inbox (mcp__bus__inbox) for what it sent, answer "
                f"through mcp__bus__send, save any design change with architect save, and once it is answered end your Session with "
                f"mcp__bus__architect_end.")
    return (f"Diagram debt ({item['id']}): {', '.join(item['debts'])} open. {QUEUE_RUN}List them with mcp__bus__diagram_debt, update "
            f"DESIGN.md and its diagram to show what landed and run architect save, or confirm a landing needs no change with "
            f"mcp__bus__diagram_clear; then end your Session with mcp__bus__architect_end.")


def step() -> dict | None:
    """One look at the queue, as the server job: start the next item in a fresh Architect when the Slot is free."""
    from coordinator import architect, bus, setup
    item = bus.call("architect.next", panes=setup.running(AGENT))
    if not item:
        return None
    try:
        started = architect.start(task=task(item), remote_control=False)
    except (Exception, SystemExit) as e:
        bus.call("architect.started", id=item["id"], why=f"{type(e).__name__}: {e}"[:300])
        raise
    if started.get("architect") != "started":
        # One already in its pane that the bus did not count: it holds the Slot, so the item waits.
        bus.call("architect.started", id=item["id"], why="an Architect was already running")
        return None
    return bus.call("architect.started", id=item["id"], session=started["session"])
