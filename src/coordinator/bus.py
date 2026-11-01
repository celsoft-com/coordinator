"""The bus: the typed store of every Session and Message, held in memory under one lock and saved atomically on every change."""

import hashlib
import os
import threading
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from coordinator.model import Message, Session

KEEP_MESSAGES = 5000


class Unknown(LookupError):
    pass


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class State(BaseModel):
    sessions: dict[str, Session] = Field(default_factory=dict)
    messages: list[Message] = Field(default_factory=list)
    seq: int = 0
    catalog: int = 1
    settings: dict[str, Any] = Field(default_factory=dict)


class Bus:
    def __init__(self, path: Path | None):
        self.path = path
        self.cond = threading.Condition()
        self.state = State.model_validate_json(path.read_text()) if path and path.exists() else State()

    def _changed(self) -> None:
        if self.path:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            tmp = self.path.with_suffix(".tmp")
            with open(tmp, "w") as f:
                f.write(self.state.model_dump_json(by_alias=True, indent=1))
                f.flush()
                os.fsync(f.fileno())
            tmp.replace(self.path)
        self.cond.notify_all()

    def snapshot(self) -> State:
        with self.cond:
            return self.state.model_copy(deep=True)

    # Sessions

    def session(self, sid: str) -> Session:
        with self.cond:
            s = self.state.sessions.get(sid)
            if not s:
                raise Unknown(f"no Session named {sid!r}")
            return s.model_copy()

    def sessions(self) -> list[Session]:
        with self.cond:
            return [s.model_copy() for s in self.state.sessions.values()]

    def add_session(self, session: Session) -> Session:
        with self.cond:
            self.state.sessions[session.id] = session.model_copy()
            self._changed()
            return session

    def update_session(self, sid: str, **fields) -> None:
        with self.cond:
            s = self.state.sessions.get(sid)
            if not s:
                raise Unknown(f"no Session named {sid!r}")
            if any(getattr(s, k) != v for k, v in fields.items()):
                for k, v in fields.items():
                    setattr(s, k, v)
                self._changed()

    def find(self, **match) -> Session | None:
        """The first Session whose fields all equal the given ones."""
        with self.cond:
            for s in self.state.sessions.values():
                if all(getattr(s, k) == v for k, v in match.items()):
                    return s.model_copy()
        return None

    def key_of(self, sid: str) -> str:
        """A Session's key for showing it, or the id itself (sean, bus) when it names no Session."""
        with self.cond:
            s = self.state.sessions.get(sid)
            return s.key if s else sid

    def by_token(self, token: str) -> Session | None:
        found = self.find(token=token_hash(token))
        return found if found and found.is_live else None

    # Messages

    def record(self, sender: str, to: str, type_name: str, body: dict, **extra) -> Message:
        with self.cond:
            self.state.seq += 1
            msg = Message(id=self.state.seq, sender=sender, to=to, type=type_name, body=body, **extra)
            self.state.messages.append(msg)
            del self.state.messages[:-KEEP_MESSAGES]
            self._changed()
            return msg.model_copy()

    def pending(self, sid: str) -> list[Message]:
        with self.cond:
            return [m.model_copy() for m in self.state.messages if m.to == sid and not m.delivered]

    def deliver(self, sid: str, ids: list[int], at: str) -> None:
        with self.cond:
            wanted = set(ids)
            for m in self.state.messages:
                if m.id in wanted and m.to == sid and not m.delivered:
                    m.delivered = at
            self._changed()

    # The catalog version and settings

    def catalog_version(self) -> int:
        with self.cond:
            return self.state.catalog

    def catalog_seen(self, sid: str) -> None:
        with self.cond:
            self.state.sessions[sid].catalog_seen = self.state.catalog
            self._changed()

    def bump_catalog(self) -> None:
        with self.cond:
            self.state.catalog += 1
            self._changed()

    def stored_settings(self) -> dict[str, Any]:
        with self.cond:
            return dict(self.state.settings)

    def set_settings(self, changes: dict[str, Any]) -> None:
        with self.cond:
            self.state.settings.update(changes)
            self._changed()
