"""Wake-ups: how the bus gets an agent to read its inbox, and how a missed one is caught.

A Herdr line typed into the agent's pane is the wake-up (Sean: start with what works today and tune it as issues show
up). Every wake-up must be acknowledged: reading the inbox acknowledges it. One not acknowledged within ACK_SECONDS of
being typed is a missed wake-up, raised as a failure to the agent's lead; it is tried again after RETRY_SECONDS.
An urgent message (routing.send, urgent) is woken for at once even while the agent works, never into a Dialog; one typed
into a working agent is missed only after URGENT_ACK_SECONDS.
"""
import time
from datetime import datetime, timezone

from coordinator import architect_queue, holds
from coordinator.bus import Refused, op

ACK_SECONDS = 45
# An urgent Wake-Up typed while the agent works waits in Claude's input until Claude reads it (at its next tool call, or
# when its turn ends), so it has longer to be acknowledged: the same five minutes a worker may be silent (liveness.LIMITS).
URGENT_ACK_SECONDS = 300
RETRY_SECONDS = 120
# A released worker can still be running in its pane, so a message from its lead still wakes it.
WAKEABLE = ("starting", "running", "released")


def stamp() -> str:
    from coordinator.effort import now
    return now()


def age(at: str | None, now: float) -> float:
    return now - datetime.fromisoformat(at).timestamp() if at else 0.0


def unread(state: dict, agent_id: str) -> list[dict]:
    return [m for m in state.get("inbox", {}).get(agent_id, []) if not m.get("read") and not architect_queue.waits(state, m)]


def text(agent: dict, wake_id: str, messages: list[dict]) -> str:
    senders = sorted({m.get("from", "system") for m in messages})
    urgent = sorted({m.get("from", "system") for m in messages if m.get("urgent")})
    # Agents reach the bus through its MCP tools only (Sean's standing order), and every launch gives them those tools.
    return (f"BUS {wake_id}: {'URGENT from ' + ', '.join(urgent) + ': stop and read it before anything else. ' if urgent else ''}"
            f"{len(messages)} new on the bus from {', '.join(senders)}. "
            "Read them now with the bus inbox tool (mcp__bus__inbox); reading acknowledges this wake-up.")


@op("wake.plan", writes=False)
def _plan(state, caller, now):
    """What the waker must do now: agents to wake, and wake-ups that were missed."""
    due, missed = [], []
    for agent_id, agent in state.get("agents", {}).items():
        # An agent that left its Lifecycle or is held can no longer read a wake-up, so one still pending is never missed.
        if agent.get("lifecycle") not in WAKEABLE or not agent.get("pane") or agent.get("kind", "claude") != "claude":
            continue
        if holds.unreachable(state, agent):
            continue
        wake = state.get("wakes", {}).get(agent_id)
        if wake and wake.get("typed") and not wake.get("acked") and not wake.get("missed"):
            if age(wake["typed"], now) >= (URGENT_ACK_SECONDS if wake.get("busy") else ACK_SECONDS):
                missed.append({"agent": agent_id, "wake": wake["id"], "lead": agent.get("lead"), "pane": agent.get("pane")})
            continue
        messages = unread(state, agent_id)
        urgent = any(m.get("urgent") for m in messages)
        # An urgent message is not kept waiting out the retry after a missed Wake-Up.
        if wake and wake.get("missed") and age(wake["missed"], now) < RETRY_SECONDS and not urgent:
            continue
        if messages:
            n = state.get("wake_ids", 0) + len(due) + 1
            due.append({"agent": agent_id, "pane": agent["pane"], "wake": f"w{n}", "text": text(agent, f"w{n}", messages), "urgent": urgent})
    return {"due": due, "missed": missed}


@op("wake.typed")
def _typed(state, caller, agent, wake, text="", busy=False):
    """A Wake-Up was typed; busy says it went into a working agent, which reads it only at its next tool call or turn end."""
    state["wake_ids"] = max(state.get("wake_ids", 0), int(wake[1:]))
    previous = state.get("wakes", {}).get(agent, {})
    state.setdefault("wakes", {})[agent] = {"id": wake, "typed": stamp(), "tries": previous.get("tries", 0) + 1 if previous.get("missed") else 1,
                                            **({"busy": True} if busy else {})}
    return state["wakes"][agent]


@op("wake.missed")
def _missed(state, caller, agent, wake):
    """A wake-up not acknowledged in time: kept on the agent's wake record and raised as a failure to its lead."""
    record = state.get("wakes", {}).get(agent)
    if not record or record["id"] != wake or record.get("acked") or record.get("missed"):
        return {"raised": False}
    record["missed"] = stamp()
    from coordinator import failures
    failure = failures.raise_failure(state, agent, "missed-wake", f"{agent} did not acknowledge {'urgent ' if record.get('busy') else ''}wake-up {wake} within {URGENT_ACK_SECONDS if record.get('busy') else ACK_SECONDS} seconds",
                                     wake=wake)
    return {"raised": True, "failure": failure["id"]}


@op("wake.restarted")
def _restarted(state, caller):
    """The bus server just started: every wake-up still waiting for its acknowledgement was typed while the server was
    stopping or down (an agent's MCP call then gets ECONNREFUSED), so each is dropped and its agent is woken again."""
    dropped = [a for a, w in state.get("wakes", {}).items() if w.get("typed") and not w.get("acked") and not w.get("missed")]
    for agent_id in dropped:
        state["wakes"][agent_id] = {"id": state["wakes"][agent_id]["id"], "dropped": stamp()}
    return {"dropped": dropped}


@op("ack")
def _ack(state, caller, wake=None, id=None):
    who = (caller or {}).get("id") or id
    if not who:
        raise Refused("this call carries no agent identity")
    return acknowledge(state, who, wake)


def forget(state: dict, agent_id: str) -> None:
    """An agent leaving its Lifecycle takes its pending wake-up with it, so a later start does not find it overdue."""
    state.get("wakes", {}).pop(agent_id, None)


def acknowledge(state: dict, agent_id: str, wake: str | None = None) -> dict:
    record = state.get("wakes", {}).get(agent_id)
    if not record or record.get("acked") or (wake and record["id"] != wake):
        return {"acked": None}
    record["acked"] = stamp()
    return {"acked": record["id"]}


def step(now: float | None = None) -> dict:
    """One pass of the waker: type each due wake-up into a pane at its prompt, and raise each missed one."""
    from coordinator import agents, bus, herdr
    plan = bus.call("wake.plan", now=now or time.time())
    woken, skipped = [], []
    for w in plan["due"]:
        try:
            # A typed line lands in whatever Dialog is open, so never wake into one. A working agent takes a typed line as
            # its next input, which is safe but late, so only an urgent message wakes one that is working.
            status = agents.status(w["pane"])
            if status not in (("idle", "done", "working") if w["urgent"] else ("idle", "done")) or not agents.at_prompt(w["pane"]):
                skipped.append(w["agent"])
                continue
            herdr.prompt(w["pane"], w["text"])
        except (herdr.HerdrError, agents.AgentError):
            skipped.append(w["agent"])
            continue
        bus.call("wake.typed", agent=w["agent"], wake=w["wake"], text=w["text"], busy=status == "working")
        woken.append(w["agent"])
    raised = [m["agent"] for m in plan["missed"] if bus.call("wake.missed", agent=m["agent"], wake=m["wake"])["raised"]]
    return {"woken": woken, "waiting": skipped, "missed": raised}


def loop(interval: float = 3) -> None:
    from coordinator import blocked, context, failures, lifecycle, liveness, mirror, usage
    while True:
        # Herdr's view is refreshed first, so the Web Page and the waker read the same moment; a usage limit is read before
        # anything is woken, so a frozen Session is held before the waker types into it.
        for work in (mirror.refresh, usage.step, step, blocked.step, lambda: failures.step(time.time()), lambda: liveness.step(time.time()), lambda: lifecycle.step(time.time()), context.step):
            try:
                work()
            except (Exception, SystemExit):
                # A refused bus op is a SystemExit; the waker keeps going whatever one pass hit.
                pass
        time.sleep(interval)
