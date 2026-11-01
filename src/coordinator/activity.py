import re
from datetime import datetime

# Journal events turned into lines a person reads; events not listed here are bookkeeping and stay off the page.
LINES = {
    "created": lambda e: "Effort created" + (f" from the {e['archetype']} Archetype" if e.get("archetype") not in (None, "default") else ""),
    "launched": lambda e: "Coordinator resumed" if e.get("resumed") else "Coordinator started",
    "stopped": lambda e: "Coordinator stopped on request",
    "enlisted": lambda e: f"{e['agent']} joined" + (f" as {e['role']}" if e.get("role") not in (None, "dev") else ""),
    "discharged": lambda e: f"{e['agent']} left the Roster",
    "told": lambda e: f"Told {e['agent']}: {first(e.get('told') or e.get('queued') or '')}",
    "chose": lambda e: f"Answered {e['agent']}'s question: {first(e.get('chose') or e.get('typed') or '')}",
    "approved": lambda e: f"Approved a permission prompt for {e['agent']}",
    "escalated": lambda e: f"Asked Sean ({e['id']}): {first(e.get('context') or e.get('request') or '')}",
    "decision": lambda e: f"Asked Sean ({e['id']}): {first(e.get('context') or '')}",
    "resolved": lambda e: f"Settled {e['id']}" + (f": {first(e['outcome'])}" if e.get("outcome") else ""),
    "queue-dropped": lambda e: f"{e.get('by')} dropped {e.get('item')} ({e['id']}) from the Architect Queue: {first(e.get('why') or '')}",
    "force-closed": lambda e: f"Overwatcher closed {e['id']}: {first(e.get('reason') or '')}",
    "decided": lambda e: f"Decided without Sean: {first(e.get('text') or '')}",
    "issue": lambda e: f"Logged a Follow-Up: {first(e.get('text') or e.get('title') or '')}",
    "report": lambda e: f"Status Report: {e['state']}",
    "hold": lambda e: f"Hold: {first(e.get('reason') or '')}",
    "hold-cleared": lambda e: "Hold cleared",
    "rotated": lambda e: f"{e['agent']} rotated to a fresh Session",
    "revived": lambda e: f"{e['agent']} resumed after its Claude left" + (" its pane, in a new pane" if e.get("pane") else ""),
    "repaned": lambda e: f"{e['agent']} started again in a new pane: {e['why']}",
    "rehomed": lambda e: f"{e['agent']} moved to its own workspace",
    "quality_review": lambda e: f"Quality Review started for {e['agent']}'s repo",
    "quality_posted": lambda e: f"Quality Review posted for {e.get('repo')}: {len(e.get('posted') or [])} recommendations",
    "landed": lambda e: f"Landed: {', '.join(c.split(' ', 1)[-1] for c in e.get('commits') or [])}",
    "routed": lambda e: f"Plan {e.get('plan')} piece {e.get('piece')} arrived: {e.get('title', '')}",
    "rotate-unbriefed": lambda e: f"{e['agent']} restarted but was not briefed",
    "watch": lambda e: watch_line(e.get("line", "")),
    "thread": lambda e: (f"Sean answered {e['id']}: {first(e['text'])}" if e.get("sender") == "sean" else f"Coordinator replied on {e['id']}: {first(e['text'])}"),
}


def first(text: str, limit: int = 140) -> str:
    line = " ".join(str(text).split())
    return line if len(line) <= limit else line[: limit - 1] + "…"


def watch_line(line: str) -> str | None:
    fields = dict(re.findall(r'(\w+)=("[^"]*"|\S+)', line))
    fields = {k: v.strip('"') for k, v in fields.items()}
    agent = fields.get("agent")
    if not agent:
        return None
    if "approved" in fields:
        return f"Approved a permission prompt for {agent}"
    if fields.get("status") == "reaped":
        return f"{agent} was reaped for idling"
    if fields.get("status") == "exited":
        return f"{agent} exited: " + ("Herdr closed its pane" if fields.get("pane") == "gone" else "Claude left its pane")
    if fields.get("status") == "gone":
        return f"{agent} exited"
    if fields.get("need") in ("question", "review"):
        return f"{agent} asked: {first(fields.get('q') or fields.get('questions') or '')}"
    if fields.get("status") == "blocked":
        return f"{agent} is blocked" + (f" for {fields['stuck']} minutes" if fields.get("stuck") else "")
    return None


def lines(journal: list[dict], resolved: list[dict] = (), limit: int = 15) -> list[tuple[str, str]]:
    settled = [{"at": r.get("resolved", r.get("at", "")), "event": "resolved", "id": r["id"], "outcome": r.get("outcome")} for r in resolved]
    found = []
    # Newest first; events logged in the same second keep their Journal order, so the later one still reads as newer.
    ordered = [e for _, e in sorted(enumerate([*journal, *settled]), key=lambda pair: (pair[1].get("at", ""), pair[0]), reverse=True)]
    for e in ordered:
        render = LINES.get(e.get("event"))
        try:
            text = render(e) if render else None
        except (KeyError, TypeError):
            text = None
        if text:
            found.append((stamp(e.get("at", "")), text))
        if len(found) >= limit:
            break
    return found


def stamp(at: str) -> str:
    try:
        t = datetime.fromisoformat(at).astimezone()
    except ValueError:
        return ""
    # Every time on the Web Page goes through here: Sean's local zone, one format, more of the date only as it gets older.
    days = (datetime.now().astimezone().date() - t.date()).days
    return t.strftime("%H:%M") if days == 0 else t.strftime("%a %H:%M") if 0 < days < 7 else f"{t:%b} {t.day} {t:%H:%M}"
