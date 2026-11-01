"""What the Web Page shows, computed from the bus alone: open Sessions grouped by their keys, every Message, and the settings."""

from pydantic import BaseModel, Field

from coordinator import settings
from coordinator.model import BUS, SEAN, Message, Session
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
    """Open Sessions by key, each slash a level; Sessions sharing a key sit together under it, one per repo."""
    root = KeyNode(name="", path="")
    for s in sorted(sessions, key=lambda s: (s.key.lower(), s.repo or "", s.started)):
        node = root
        for depth, part in enumerate(s.key.split("/")):
            node = node.children.setdefault(part, KeyNode(name=part, path="/".join(s.key.split("/")[:depth + 1])))
        node.sessions.append(s.id)
    return root.view()["children"]


def label(sid: str, sessions: dict[str, Session]) -> str:
    return sessions[sid].key if sid in sessions else sid


def text_of(m: Message, sessions: dict[str, Session]) -> str:
    body = m.body
    if m.type in ("message", "status"):
        return body.get("text", "")
    if m.type == "start":
        where = f" in {body['repo']}" if body.get("repo") else ""
        return f"start {body.get('type')} {body.get('key', '')}{where}: {body.get('task', '')}"
    if m.type == "stop":
        return f"stop {label(body.get('to', ''), sessions)}"
    return str(body)


def session_view(s: Session, sessions: dict[str, Session]) -> dict:
    started = sorted((o for o in sessions.values() if o.parent == s.id and o.is_live), key=lambda o: o.started)
    return {**s.model_dump(mode="json", exclude={"token", "catalog_seen"}), "wired": s.is_wired,
            "parent_key": label(s.parent, sessions) if s.parent and s.parent != SEAN else s.parent,
            "started_ids": [o.id for o in started]}


def model(system: System) -> dict:
    state = system.bus.snapshot()
    sessions = state.sessions
    live = [s for s in sessions.values() if s.is_live]
    msgs = [{"id": m.id, "at": m.at, "from": m.sender, "to": m.to, "from_label": label(m.sender, sessions),
             "to_label": label(m.to, sessions), "type": m.type, "text": text_of(m, sessions), "delivered": m.delivered}
            for m in state.messages[-SHOW_MESSAGES:]]
    return {"tree": key_tree(live), "sessions": {s.id: session_view(s, sessions) for s in live}, "messages": msgs,
            "inbox": [m for m in msgs if m["to"] == SEAN], "bus": BUS,
            "types": [t.catalog() for t in system.types.values()], "repos": system.catalogs.repo_list(),
            "settings": settings.describe(system.config.current())}
