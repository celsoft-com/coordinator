"""What the Web Page shows, computed from the bus alone: every Session the bus still knows, one per lane, grouped by their keys, every Message, and the settings."""

from pydantic import BaseModel, Field

from coordinator import settings
from coordinator.model import BUS, SEAN, Issue, Message, Session
from coordinator.system import System

SHOW_MESSAGES = 300


class KeyNode(BaseModel):
    """One segment of a key path: the Sessions whose key ends here, and the deeper segments under it."""
    name: str
    path: str
    sessions: list[str] = Field(default_factory=list)
    children: dict[str, "KeyNode"] = Field(default_factory=dict)

    def view(self) -> dict:
        return {"name": self.name, "path": self.path, "sessions": self.sessions,
                "children": [c.view() for c in sorted(self.children.values(), key=lambda c: c.name.lower())]}


def key_tree(sessions: list[Session]) -> list[dict]:
    """Sessions by key, each slash a level; Sessions sharing a key sit together under it, one per repo."""
    root = KeyNode(name="", path="")
    for s in sorted(sessions, key=lambda s: (s.key.lower(), s.repo or "", s.started)):
        node = root
        for depth, part in enumerate(s.key.split("/")):
            node = node.children.setdefault(part, KeyNode(name=part, path="/".join(s.key.split("/")[:depth + 1])))
        node.sessions.append(s.id)
    return root.view()["children"]


def text_of(m: Message) -> str:
    body = m.body
    if m.type in ("message", "status"):
        return body.get("text", "")
    if m.type == "start":
        return f"start {body.get('type')} at {m.started or '?'}: {body.get('task', '')}"
    if m.type in ("stop", "resume"):
        return f"{m.type} {body.get('to', '')}"
    if m.type == "issue":
        return f"{body.get('issue')} {body.get('event')}" + (f": {body['text']}" if body.get("text") else "")
    if m.type == "catalog":
        return "the catalog of Agent Types and Message Types changed"
    return str(body)


def session_view(s: Session, sessions: dict[str, Session]) -> dict:
    started = sorted((o for o in sessions.values() if s.address and o.parent == s.address and o.is_live), key=lambda o: o.started)
    return {**s.model_dump(mode="json", exclude={"token"}), "wired": s.is_wired, "address": s.address, "started_ids": [o.id for o in started]}


def issue_view(i: Issue) -> dict:
    return {**i.model_dump(mode="json"), "address": i.address}


def shown(sessions: dict[str, Session]) -> list[Session]:
    """Every Session the bus still knows until it is forgotten: a lane's live agent, else its latest, and each of Sean's own without a lane."""
    lanes: dict[str, Session] = {}
    loose = []
    for s in sessions.values():
        if not s.address:
            loose.append(s)
        elif s.address not in lanes or (s.is_live, s.started) > (lanes[s.address].is_live, lanes[s.address].started):
            lanes[s.address] = s
    return [*lanes.values(), *loose]


def model(system: System) -> dict:
    state = system.bus.snapshot()
    sessions = state.sessions
    live = shown(sessions)
    msgs = [{"id": m.id, "at": m.at, "from": m.sender, "to": m.to, "type": m.type, "text": text_of(m), "about": m.body.get("about") or m.body.get("issue"),
             "delivered": m.delivered} for m in state.messages[-SHOW_MESSAGES:]]
    return {"tree": key_tree(live), "sessions": {s.id: session_view(s, sessions) for s in live},
            "addresses": {s.address: s.id for s in live if s.address}, "messages": msgs,
            "inbox": [m for m in msgs if m["to"] == SEAN], "bus": BUS,
            "issues": [issue_view(i) for i in sorted(state.issues.values(), key=lambda i: (i.repo.lower(), i.opened_at))],
            "types": [t.catalog() for t in system.types.values()], "repos": system.catalogs.repo_list(),
            "settings": settings.describe(system.config.current())}
