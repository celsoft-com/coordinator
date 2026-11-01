import json
import time
import urllib.error
from pathlib import Path

from coordinator import agents, bus, llm
from coordinator.effort import Effort, now
# A working agent writes its transcript constantly, so a line is redone at most once a minute; an idle one never.
DEBOUNCE_SECONDS = 60
POLL_SECONDS = 30
TAIL_BYTES = 200_000
PROMPT = """You write the one-line status of a coding agent for its owner's dashboard.
From the agent's recent transcript, say what it is doing right now in at most 12 words, present tense, plain engineering terms.
If it is waiting on someone, say for what. No preamble, no quotes, no trailing period."""


def recent(path: Path, entries: int = 20, limit: int = 6000) -> str:
    # The newest turns only: the tail of the file, as short lines of what was said and which tools ran.
    with path.open("rb") as f:
        f.seek(0, 2)
        f.seek(max(0, f.tell() - TAIL_BYTES))
        lines = f.read().decode(errors="replace").splitlines()[1:]
    found = []
    for raw in lines:
        try:
            entry = json.loads(raw)
        except ValueError:
            continue
        role = entry.get("type")
        content = (entry.get("message") or {}).get("content")
        blocks = [{"type": "text", "text": content}] if isinstance(content, str) else content or []
        for b in blocks if role in ("user", "assistant") else []:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "text" and b.get("text", "").strip():
                found.append(f"{role}: {' '.join(b['text'].split())[:400]}")
            elif b.get("type") == "tool_use":
                args = b.get("input") or {}
                detail = args.get("description") or args.get("command") or args.get("file_path") or args.get("pattern") or ""
                found.append(f"tool {b.get('name')}: {' '.join(str(detail).split())[:200]}")
    return "\n".join(found[-entries:])[-limit:]


def save(session: str, cache: dict) -> None:
    bus.write(["status", session], cache)


def line(session: str | None) -> str | None:
    return view(session).get("line")


def fallback(text: str) -> str | None:
    tools = [t for t in text.splitlines() if t.startswith("tool ")]
    said = [t for t in text.splitlines() if t.startswith("assistant: ")]
    pick = tools[-1][5:] if tools else said[-1][11:] if said else None
    return pick[:100] if pick else None


STOPPED = ("idle", "done")


def view(session: str | None) -> dict:
    # Each agent's status line is bus state, so the Web Page reads it with the rest.
    return bus.read(["status", session], {}) if session else {}


def refresh(cwd: str | None, session: str | None, at: float | None = None, herdr_status: str | None = None) -> bool:
    if not cwd or not session:
        return False
    path = agents.transcript(cwd, session)
    if not path.exists():
        return False
    stat, at = path.stat(), at or time.time()
    cache = view(session)
    unchanged = (cache.get("mtime"), cache.get("size")) == (stat.st_mtime, stat.st_size)
    stopped = herdr_status in STOPPED
    # The moment an agent stops, its line is redone from its last turn, so a stopped agent never shows a line from mid-work.
    stopping = stopped and not cache.get("stopped_at")
    if not stopped and cache.get("stopped_at"):
        cache = {**cache, "stopped_at": None}
        save(session, cache)
    if not unchanged:
        # A transcript that changed is a sign of life for its agent (liveness.py).
        bus.call("agent.seen", session=session)
    if not stopping and (unchanged or at - cache.get("checked", 0) < DEBOUNCE_SECONDS):
        return False
    text = recent(path)
    new = None
    if text and llm.available():
        try:
            new = llm.complete(llm.ROUTER, PROMPT, text)["content"].strip().splitlines()[0].strip(" .\"'")[:140]
        except (urllib.error.URLError, KeyError, IndexError, TimeoutError, OSError):
            new = None
    new = new or fallback(text) or cache.get("line")
    marker = {"stopped_at": now() if stopping else cache.get("stopped_at")} if stopped else {}
    save(session, ({"line": new, "mtime": stat.st_mtime, "size": stat.st_size, "checked": at, "at": now(), **marker}))
    return True


def members() -> list[dict]:
    # Every page's Roster: Maintenance, Harness, and Architect pages too, or their agents' transcripts are never a sign of life.
    return [m for work in Effort.every() for m in work.roster.values()]


def refresh_all() -> int:
    from coordinator import herdr

    try:
        live = {a["pane_id"]: a for a in herdr.agents()}
    except herdr.HerdrError:
        live = {}
    done = 0
    for m in members():
        agent = live.get(m.get("pane_id")) or {}
        session = (agent.get("agent_session") or {}).get("value") or m.get("session")
        done += refresh(agent.get("cwd") or m.get("cwd"), session, herdr_status=agent.get("agent_status"))
    return done


def loop() -> None:
    while True:
        try:
            refresh_all()
        except (OSError, ValueError, bus.Refused):
            pass
        time.sleep(POLL_SECONDS)
