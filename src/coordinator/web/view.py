"""What the Web Page shows, computed from the bus alone: open Sessions as a tree under Sean's own, every Message, and the settings."""

from pydantic import BaseModel, Field

from coordinator import settings
from coordinator.model import SEAN, Message, Session
from coordinator.system import System

SHOW_MESSAGES = 300


class Node(BaseModel):
    """One open Session and the open Sessions it started."""
    session: Session
    children: list["Node"] = Field(default_factory=list)

    def view(self) -> dict:
        s = self.session
        return {**s.model_dump(mode="json", exclude={"token", "claude_session", "catalog_seen"}), "wired": s.is_wired,
                "children": [c.view() for c in self.children]}


def text_of(m: Message) -> str:
    body = m.body
    if m.type in ("message", "status"):
        return body.get("text", "")
    if m.type == "start":
        where = f" in {body['repo']}" if body.get("repo") else ""
        return f"start {body.get('type')} ({m.started or '?'}){where}: {body.get('task', '')}"
    if m.type == "stop":
        return f"stop {body.get('to')}"
    return str(body)


def tree(sessions: list[Session]) -> list[Node]:
    # Only Sessions whose Herdr pane is still open are shown; an ended one stays on the bus, and in the Messages, as history.
    nodes = {s.id: Node(session=s) for s in sorted(sessions, key=lambda s: s.started) if s.is_live}
    roots = []
    for node in nodes.values():
        parent = nodes.get(node.session.parent) if node.session.parent not in (None, SEAN) else None
        (parent.children if parent else roots).append(node)
    return roots


def model(system: System) -> dict:
    state = system.bus.snapshot()
    msgs = [{"id": m.id, "at": m.at, "from": m.sender, "to": m.to, "type": m.type, "text": text_of(m), "delivered": m.delivered}
            for m in state.messages[-SHOW_MESSAGES:]]
    return {"roots": [n.view() for n in tree(list(state.sessions.values()))], "messages": msgs,
            "inbox": [m for m in msgs if m["to"] == SEAN], "live": sorted(s.id for s in state.sessions.values() if s.is_live),
            "types": [t.catalog() for t in system.types.values()], "repos": system.catalogs.repo_list(),
            "settings": settings.describe(system.config.current())}
