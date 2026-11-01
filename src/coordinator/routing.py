"""Who talks to whom, and where each change goes.

Agents talk up to their lead and down to the agents they lead, unless an agent is made open to all. A Review Agent's
replies go only back to the agent it reviews for. The Architect, the Maintainer, and every Planner always reach each other
(LINKS). Until its Plan is approved or rejected a Planner reaches only the Architect, and only its lead and the Architect
reach it.
Every change is published by its type, and the bus puts it in the inbox of exactly the agents it concerns.
"""
from fnmatch import fnmatch

from coordinator import architect_queue, diagram
from coordinator.bus import Refused, op
from coordinator.lifecycle import ENDED

# Agents that left on purpose drop out of talks_to: stopped (a handed-off Planner, an Effort Sean stopped), released, retired.
GONE = ("stopped", "released", "retired")
# Roles that always reach each other, whatever their leads, so Plans are judged and design questions answered with no relay.
LINKS = {"architect": ("maintainer", "planner"), "maintainer": ("architect",), "planner": ("architect",)}
# Which roles a changed file concerns, first match wins: a role re-reads what it follows; everyone in this repo reads CLAUDE.md.
IN_REPO = ("overwatch", "coordinator", "planner", "maintainer", "maintenance", "harness", "architect")
# The bus, for diagram debt: the files whose change is a change to bus state, ops, routing, MCP tools, or server jobs,
# including every module that registers a bus op (a test keeps them here). This is the one list; a landing that changes
# any of them leaves the Design Document's diagram behind (diagram.py).
BUS_FILES = tuple(f"src/coordinator/{m}.py" for m in (
    "bus", "busserver", "server", "routing", "repair", "jobs", "wake", "mirror", "failures", "liveness", "context", "lifecycle",
    "registry", "identity", "holds", "blocked", "reports", "messages", "heartbeat", "diagram", "architect_queue", "outbox", "launch", "limits", "herdr", "workqueue", "runs", "plangate", "committer", "landings", "usage", "readiness", "pages", "stopgate", "toolargs")) + (".mcp.json",)
# Roles that run a Watcher, told to restart it when scripts land.
WATCHERS = ("overwatch", "coordinator")
FILE_RULES = (
    ("roles/overwatch.md", ("overwatch",)),
    ("roles/coordinator.md", ("coordinator",)),
    ("roles/repo.md", ("repo",)),
    ("roles/planner.md", ("planner",)),
    ("roles/maintainer.md", ("maintainer",)),
    ("roles/maintenance.md", ("maintenance",)),
    ("roles/harness*.md", ("harness",)),
    ("roles/architect.md", ("architect",)),
    ("roles/quality.md", ("quality",)),
    ("roles/review*.md", ("review",)),
    ("CLAUDE.md", IN_REPO),
    ("GLOSSARY.md", IN_REPO),
    ("harness/skills/*", ("overwatch", "coordinator", "planner", "maintainer", "maintenance", "harness", "architect", "repo", "review", "quality")),
    (BUS_FILES, ("overwatch", "coordinator", "architect")),
    ("src/*", ("overwatch", "coordinator")),
    (".claude/hooks/*", ("overwatch", "coordinator", "planner")),
    (".claude/settings*", ("overwatch", "coordinator", "planner")),
    ("archetypes/*", ("overwatch", "coordinator")),
)
INBOX_KEPT = 200
# The change types publish routes; each concerns only the agent it went to, unlike a message from another agent.
ROUTED = ("files", "lifecycle", "report", "failure", "decision", "brief", "plan")


def stamp() -> str:
    from coordinator.effort import now
    return now()


def silent(agent: dict) -> bool:
    # A Planner is cut off from every agent but the Architect until Sean approves or rejects its Plan.
    return agent["role"] == "planner" and not agent.get("cleared")


def still_led(me: dict, other: dict) -> bool:
    # A released worker may still be running in its pane, so the lead that started it keeps talking to it until it is
    # retired; the worker reaches its lead as before, since the lead is still running.
    return other.get("lead") == me["id"] and other.get("lifecycle") == "released"


def relation(me: dict, other: dict) -> str | None:
    """How one agent may reach another: linked, lead, agent, open, or not at all."""
    if other["role"] in LINKS.get(me["role"], ()):
        return "linked"
    if silent(me):
        return None
    if other.get("lead") == me["id"]:
        # The lead that opened a Planner briefs and tells it before approval, though the Planner may not answer it yet.
        return "agent"
    if silent(other):
        return None
    if me.get("lead") == other["id"]:
        return "lead"
    if me["role"] != "review" and (me.get("open") or (other.get("open") and other["role"] != "review")):
        return "open"
    return None


def related(state: dict, agent_id: str) -> dict[str, str]:
    """Every agent this one may talk to, each with how they are related: linked, lead, agent, or open."""
    agents = state.get("agents", {})
    me = agents.get(agent_id)
    if not me:
        return {}
    found = {}
    for i, a in agents.items():
        # The Architect is started for the work sent to it (architect_queue), so it stays in reach out of its Lifecycle.
        if i == agent_id or (a.get("lifecycle") in GONE and not still_led(me, a) and not architect_queue.reaches(a)):
            continue
        if how := relation(me, a):
            found[i] = how
    return found


def matches(f: str, pattern: str | tuple) -> bool:
    return any(fnmatch(f, p) for p in ((pattern,) if isinstance(pattern, str) else pattern))


def files_for(role: str, files: list[str]) -> list[str]:
    hits = []
    for f in files:
        rule = next((roles for pattern, roles in FILE_RULES if matches(f, pattern)), ())
        if role in rule:
            hits.append(f)
    return hits


def bus_files(files: list[str]) -> list[str]:
    return [f for f in files if matches(f, BUS_FILES)]


def landing_text(files: list[str], commits: list[str], role: str = "", deleted: list[str] = ()) -> str:
    # A file the landing deleted is gone, so it is named as gone and never as one to re-read.
    gone = sorted(f for f in files if f in deleted)
    reread = sorted(f for f in files if f.endswith(".md") and f not in deleted)
    lines = [f"System update landed: {'; '.join(c.split(' ', 1)[-1] for c in commits)}."]
    if any(f.startswith("roles/") for f in reread):
        lines.append("Your role was updated.")
    if reread:
        lines.append(f"Re-read now: {', '.join(reread)}.")
    if gone:
        lines.append(f"Deleted, so no longer read: {', '.join(gone)}.")
    if role in WATCHERS and any(f.startswith("src/") for f in files):
        lines.append("Restart your Watcher now (scripts changed).")
    if any(f.startswith((".claude/hooks/", ".claude/settings")) for f in files):
        lines.append("Hooks and settings are already live.")
    if any(f.startswith("archetypes/") for f in files):
        lines.append("Archetype changes apply to new Efforts.")
    lines.append("Act on the new rules from here on.")
    return " ".join(lines)


def recipients(state: dict, change: dict) -> dict[str, str]:
    """Each agent a change concerns, with the text it gets; agents out of their Lifecycle get nothing."""
    from coordinator import holds
    agents = {i: a for i, a in state.get("agents", {}).items() if a.get("lifecycle") not in ENDED and a.get("lifecycle") != "reaped" and not holds.held(state, a)}
    kind = change["type"]
    if kind == "files":
        found = {}
        for i, a in agents.items():
            if mine := files_for(a["role"], change["files"]):
                found[i] = landing_text(mine, change.get("commits", []), a["role"], change.get("deleted", []))
        return found
    target = change.get("agent")
    if kind in ("lifecycle", "report", "failure"):
        lead = state.get("agents", {}).get(target, {}).get("lead")
        return {lead: change["text"]} if lead in agents else {}
    if kind in ("decision", "brief"):
        return {target: change["text"]} if target in agents else {}
    if kind == "plan":
        return {"overwatch": change["text"]} if "overwatch" in agents else {}
    raise Refused(f"no route for a change of type {kind}")


def started_by(state: dict, caller: dict, agent_id: str | None) -> bool:
    # A brief comes from whoever started the agent: its lead, its lead's lead (a Coordinator for a Quality Agent), or the Overwatcher.
    agents = state.get("agents", {})
    lead = agents.get(agent_id or "", {}).get("lead")
    return caller["role"] == "overwatch" or caller["id"] in (lead, agents.get(lead or "", {}).get("lead"))


def drop(state: dict, agent_id: str, why: str) -> int:
    """Unread routed changes for an agent that will never act on them are marked read, with why; messages stay."""
    from coordinator import wake
    at, n = stamp(), 0
    for m in wake.unread(state, agent_id):
        if m.get("type") in ROUTED:
            m.update(read=at, dropped=why)
            n += 1
    return n


def deliver(state: dict, to: str, message: dict) -> dict | None:
    """Put a message in an agent's Inbox; one to the Architect goes through the Architect Queue first (architect_queue.admit),
    which may tie it to queued work or find no Architect needs it (None)."""
    if architect_queue.reaches(state.get("agents", {}).get(to) or architect_queue.standin(to) or {}):
        if (message := architect_queue.admit(state, message)) is None:
            return None
    n = state["message_ids"] = state.get("message_ids", 0) + 1
    entry = {"id": n, "at": stamp(), "to": to, **message}
    box = state.setdefault("inbox", {}).setdefault(to, [])
    box.append(entry)
    # Read messages beyond the newest INBOX_KEPT go; unread ones always stay.
    while len(box) > INBOX_KEPT and box[0].get("read"):
        box.pop(0)
    return entry


@op("talks_to", writes=False)
def _talks_to(state, caller, id=None):
    who = id or (caller or {}).get("id")
    if not who:
        raise Refused("name an agent, or call as one")
    return {"agent": who, "talks_to": related(state, who)}


@op("send")
def _send(state, caller, to, text, kind="message", ref=None, sean=False, expect=None, urgent=False):
    """One agent's message to another it is related to; the system's own processes may reach anyone, and the web
    server sends Sean's own answers marked as his. An urgent one wakes its agent even while it works (wake.py), so only
    the agent's lead, its lead's lead, the Overwatcher, or Sean (the Web Page, or his terminal, which has no identity) may send one."""
    if kind == architect_queue.QUESTION:
        raise Refused("a design question for the Architect goes with architect_ask, the one way to ask it")
    return post(state, caller, to, text, kind, ref, sean, expect, urgent)


@op("architect.ask")
def _ask(state, caller, text, expect=None):
    """A design question for the Architect, the one way to ask it: unlike a plain send, which is filed and starts nothing, it
    starts a run of a fresh Architect (architect_queue.admit), or joins the asker's item already waiting or running."""
    return post(state, caller, architect_queue.AGENT, text, architect_queue.QUESTION, expect=expect)


def post(state, caller, to, text, kind="message", ref=None, sean=False, expect=None, urgent=False):
    if sean and caller:
        raise Refused("only the Web Page sends as Sean")
    sender = (caller or {}).get("id")
    agents = state.get("agents", {})
    if to == "lead" and sender:
        to = agents.get(sender, {}).get("lead")
    target = agents.get(to) or architect_queue.standin(to)
    if not target:
        raise Refused(f"no agent {to} on the bus")
    if sender and to not in related(state, sender) and not (to not in agents and relation(agents[sender], target)):
        raise Refused(f"{sender} does not talk to {to}; it talks to {', '.join(related(state, sender)) or 'no agent'}")
    if urgent and caller and not started_by(state, caller, to):
        raise Refused(f"only {to}'s lead, its lead's lead, the Overwatcher, or Sean sends it an urgent message")
    from coordinator import holds
    if why := holds.held(state, {**target, "lifecycle": None} if architect_queue.reaches(target) else target):
        raise Refused(f"not sent: {why}; nothing paused or stopped is routed to")
    from coordinator import failures
    if sender and architect_queue.reaches(agents.get(sender, {})):
        architect_queue.asked(state, to)
    # A message to the Architect becomes Architect Queue work there (deliver), so a meeting with Sean never gets it.
    entry = deliver(state, to, {"from": sender or ("sean" if sean else "system"), "type": kind, "text": text, **({"ref": ref} if ref else {}),
                                **({"urgent": True} if urgent else {})})
    if sender:
        failures.answered(state, entry)
        if expect:
            # The sender waits for a reply: overdue, it is raised to the sender as a Failure (failures.py).
            failures.expect(state, entry, failures.REPLY_SECONDS if expect is True else float(expect))
            entry["expects"] = True
    return entry


@op("instruct")
def _instruct(state, caller, to, text, sean=False):
    """An instruction an agent can trust as Sean's or the Overwatcher's: only they may send one, and the bus, not the
    text, says who it is from. It reaches any agent, whatever their relationship."""
    if caller and caller["role"] != "overwatch":
        raise Refused("only the Overwatcher or Sean gives an instruction")
    if sean and caller:
        raise Refused("only the Web Page sends as Sean")
    if not caller and not sean:
        raise Refused("an instruction carries the Overwatcher's token or comes from Sean's Web Page")
    target = state.get("agents", {}).get(to) or architect_queue.standin(to)
    # The Architect is started for the work sent to it, so an instruction to it queues even while none runs.
    queued = bool(target) and architect_queue.reaches(target)
    if not target or (target.get("lifecycle") in GONE and not queued):
        raise Refused(f"no agent {to} on the bus to instruct")
    from coordinator import failures, holds
    if why := holds.held(state, {**target, "lifecycle": None} if queued else target):
        raise Refused(f"not sent: {why}; nothing paused or stopped is routed to")
    sender = caller["id"] if caller else "sean"
    who = "Sean" if sender == "sean" else "the Overwatcher"
    entry = deliver(state, to, {"from": sender, "type": "instruction", "verified": True,
                                "text": f"INSTRUCTION from {who}, verified by the bus: {text}"})
    failures.answered(state, entry)
    return entry


@op("publish")
def _publish(state, caller, type, text="", agent=None, files=None, commits=None, about=None, deleted=None, skip=None):
    """A change, routed by its type to exactly the agents it concerns, but none in skip; a files change names which of its files
    were deleted."""
    change = {"type": type, "text": text, "agent": agent, "files": files or [], "commits": commits or [], "deleted": deleted or []}
    if caller and type == "brief" and not started_by(state, caller, agent):
        raise Refused(f"{caller['id']} did not start {agent}, so it may not brief it")
    if type == "plan" and agent in state.get("agents", {}):
        state["agents"][agent]["cleared"] = stamp()
    routes = {to: body for to, body in recipients(state, change).items() if to not in (skip or ())}
    if type == "files":
        # The debt is Architect Queue work by itself (architect_queue.debt_waiting), shown on its page; no message carries it.
        diagram.owe(state, change["files"], change["commits"])
    sent = [m for m in (deliver(state, to, {"from": (caller or {}).get("id") or "system", "type": type, "text": body,
                                            **({"about": about} if about else {}), **({"agent": agent} if agent else {})})
                        for to, body in routes.items()) if m]
    return {"type": type, "to": [m["to"] for m in sent], "ids": [m["id"] for m in sent]}


@op("inbox")
def _inbox(state, caller, all=False, id=None):
    """The caller's messages, oldest first; unread ones are marked read as they are returned."""
    who = (caller or {}).get("id") or id
    if not who:
        raise Refused("this call carries no agent identity")
    if caller and id and id != who:
        raise Refused(f"{who} may read only its own inbox")
    box = state.get("inbox", {}).get(who, [])
    # A message for a review not yet running waits with it, so a meeting never reads it and the review finds it new.
    shown = [m for m in box if (all or not m.get("read")) and not architect_queue.waits(state, m)]
    at = stamp()
    for m in shown:
        m.setdefault("read", at)
    # Reading the inbox is how an agent acknowledges the wake-up that sent it here.
    from coordinator import wake
    wake.acknowledge(state, who)
    return shown


@op("receipts", writes=False)
def _receipts(state, caller, id):
    """Every message to and from one agent with when it was sent and read, its Wake-Up, and its open Failures."""
    to_it = state.get("inbox", {}).get(id, [])
    from_it = [m for box in state.get("inbox", {}).values() for m in box if m.get("from") == id]
    return {"agent": id, "to": to_it[-50:], "from": sorted(from_it, key=lambda m: m["id"])[-50:], "wake": state.get("wakes", {}).get(id),
            "failures": [f for f in state.get("failures", {}).values() if f["agent"] == id and f["open"]]}


@op("open")
def _open(state, caller, id, open=True):
    agent = state.get("agents", {}).get(id)
    if not agent:
        raise Refused(f"no agent {id} on the bus")
    if caller and caller["role"] != "overwatch":
        raise Refused("only the Overwatcher or Sean makes an agent open to all")
    agent["open"] = bool(open)
    return {"id": id, "open": agent["open"]}
