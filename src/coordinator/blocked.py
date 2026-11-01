"""Agents held by a Dialog: the bus reads their screen, tells their lead at once, and never lets a message wait unnoticed.

An agent without Remote Control (a worker, by the Agent Table) asks its lead with AskUserQuestion, so a Dialog on its
screen is its lead's to answer: the lead gets a `dialog` message as soon as the waker sees it. Herdr can report such an
agent working while the Dialog waits (Failure f4 came 34 minutes late that way), so the screen of a "working" agent quiet
for DIALOG_QUIET seconds is read too, and the mismatch is raised to its lead as a Failure. A message to an agent held by
a Dialog cannot be read until the Dialog is answered: one still unread after HELD_SECONDS is raised to its sender as a
Failure (to the agent's lead when the system or Sean sent it), once per message.
"""
import time
from datetime import datetime

from coordinator import holds
from coordinator.bus import op

DIALOG_QUIET = 60
HELD_SECONDS = 120
# A screen already read is read again at most this often, so the waker's 3-second loop costs little.
RECHECK_SECONDS = 30
LIVE = ("starting", "running")


def stamp() -> str:
    from coordinator.effort import now
    return now()


def age(at: str | None, now: float) -> float:
    return now - datetime.fromisoformat(at).timestamp() if at else 0.0


def asks_lead(agent: dict, table: dict) -> bool:
    # An agent Sean cannot reach by Remote Control has only its lead to answer its Dialogs.
    return not table.get(agent.get("role"), {}).get("remote_control", True)


def herdr_status(state: dict, pane: str) -> str | None:
    return next((a.get("agent_status") for a in state.get("herdr", {}).get("agents", []) if a["pane_id"] == pane), None)


@op("dialog.plan", writes=False)
def _plan(state, caller, now):
    """Screens to read (blocked, quiet while "working", or holding a Dialog already seen) and messages held by a Dialog."""
    from coordinator import launch
    from coordinator.wake import unread
    table = launch.table()
    check, held = [], []
    for agent in state.get("agents", {}).values():
        if agent.get("lifecycle") not in LIVE or not agent.get("pane") or agent.get("kind", "claude") != "claude" or not asks_lead(agent, table):
            continue
        if holds.unreachable(state, agent):
            continue
        status = herdr_status(state, agent["pane"])
        quiet = age(agent.get("seen") or agent.get("lifecycle_at"), now)
        if status == "blocked" or (status == "working" and quiet >= DIALOG_QUIET) or agent.get("dialog"):
            check.append({"agent": agent["id"], "pane": agent["pane"], "herdr": status})
        if agent.get("dialog"):
            ids = [m["id"] for m in unread(state, agent["id"]) if not m.get("undelivered") and age(m["at"], now) >= HELD_SECONDS]
            if ids:
                held.append({"agent": agent["id"], "ids": ids})
    return {"check": check, "held": held}


def summary(dialog: dict) -> str:
    what = dialog.get("question") or dialog.get("title") or ""
    options = "; ".join(dialog.get("options", []))
    return f"\"{what}\"" + (f" (options: {options})" if options else "")


@op("dialog.seen")
def _seen(state, caller, agent, dialog=None, herdr=None):
    """What the agent's screen shows now: a new Dialog goes to its lead, and one Herdr hides is raised as a Failure."""
    from coordinator import failures, routing
    record = state.get("agents", {}).get(agent)
    if not record:
        return {"new": False}
    if not dialog:
        record.pop("dialog", None)
        return {"new": False}
    key = f"{dialog['kind']}: {dialog.get('question') or dialog.get('title') or ''}"
    if (record.get("dialog") or {}).get("key") == key:
        return {"new": False}
    record["dialog"] = {"key": key, "kind": dialog["kind"], "at": stamp(), "herdr": herdr}
    lead = record.get("lead") or "overwatch"
    how = "answer it with choose" if dialog["kind"] in ("question", "review") else "approve or choose in it"
    text = f"{agent} is waiting on you in a {dialog['kind']} Dialog: {summary(dialog)}. Read it with brief and {how}; its Inbox waits until then."
    if lead in state.get("agents", {}):
        routing.deliver(state, lead, {"from": "bus", "type": "dialog", "text": text, "agent": agent})
    if herdr != "blocked":
        failures.raise_failure(state, agent, "hidden-dialog",
                               f"{agent} shows a {dialog['kind']} Dialog while Herdr says it is {herdr or 'in no state'}: {summary(dialog)}")
    return {"new": True}


@op("dialog.undelivered")
def _undelivered(state, caller, agent, ids):
    """Messages an agent cannot read while its Dialog is open, raised to each sender once."""
    from coordinator import failures
    record = state.get("agents", {}).get(agent) or {}
    dialog = record.get("dialog")
    if not dialog:
        return {"raised": []}
    by_sender: dict[str, list[dict]] = {}
    for m in state.get("inbox", {}).get(agent, []):
        if m["id"] in ids and not m.get("read") and not m.get("undelivered"):
            sender = m.get("from") if m.get("from") in state.get("agents", {}) else record.get("lead") or "overwatch"
            by_sender.setdefault(sender, []).append(m)
    raised = []
    for sender, held in by_sender.items():
        numbers = ", ".join(str(m["id"]) for m in held)
        failure = failures.raise_failure(state, agent, "undelivered",
                                         f"{agent} cannot read message {numbers} from {held[0].get('from')}: it is held by a {dialog['key']} Dialog "
                                         f"since {dialog['at']}; answer the Dialog and it reads its Inbox", to=sender)
        for m in held:
            m["undelivered"] = failure["id"]
        raised.append(failure["id"])
    return {"raised": raised}


_checked: dict[str, float] = {}


def step(now: float | None = None) -> dict:
    """One pass: read the screens the plan names, record each Dialog, and raise messages held by one."""
    from coordinator import bus, herdr, screen
    now = now or time.time()
    plan = bus.call("dialog.plan", now=now)
    seen = []
    for c in plan["check"]:
        if now - _checked.get(c["agent"], 0) < RECHECK_SECONDS:
            continue
        _checked[c["agent"]] = now
        try:
            d = screen.dialog(herdr.visible(c["pane"]))
        except herdr.HerdrError:
            continue
        shown = {"kind": d["kind"], **{k: d[k] for k in ("question", "title") if d.get(k)}, "options": [o["label"] for o in d.get("options", [])]} if d else None
        if bus.call("dialog.seen", agent=c["agent"], dialog=shown, herdr=c["herdr"])["new"]:
            seen.append(c["agent"])
    raised = [h["agent"] for h in plan["held"] if bus.call("dialog.undelivered", agent=h["agent"], ids=h["ids"])["raised"]]
    return {"dialogs": seen, "undelivered": raised}
