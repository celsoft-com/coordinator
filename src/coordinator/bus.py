"""The bus: the typed store of every Session and Message, held in memory under one lock and saved atomically on every change."""

import hashlib
import os
import threading
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field, model_validator

from coordinator.model import Issue, IssueState, Message, Session

KEEP_MESSAGES = 5000


class Unknown(LookupError):
    pass


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class State(BaseModel):
    sessions: dict[str, Session] = Field(default_factory=dict)
    messages: list[Message] = Field(default_factory=list)
    seq: int = 0
    issues: dict[str, Issue] = Field(default_factory=dict)
    catalog_fingerprint: str = ""
    settings: dict[str, Any] = Field(default_factory=dict)

    @model_validator(mode="before")
    @classmethod
    def without_user_sessions(cls, data: Any) -> Any:
        """A bus saved before every Session was an agent may hold Sessions Sean started himself (kind user); they are dropped."""
        if isinstance(data, dict) and isinstance(data.get("sessions"), dict):
            data = {**data, "sessions": {k: s for k, s in data["sessions"].items() if not (isinstance(s, dict) and s.get("kind") == "user")}}
        return data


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

    def live_at(self, lane_address: str) -> Session | None:
        """The live Session working in a lane, if any; at most one is, since a lane is a branch and its worktree."""
        with self.cond:
            return next((s.model_copy() for s in self.state.sessions.values() if s.is_live and s.address == lane_address), None)

    def lane(self, lane_address: str) -> Session | None:
        """The latest Session that ever worked in a lane: the bus's record of it, or None for a lane it never knew."""
        with self.cond:
            known = [s for s in self.state.sessions.values() if s.address == lane_address]
            return max(known, key=lambda s: s.started).model_copy() if known else None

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

    def pending(self, to: str) -> list[Message]:
        """Messages to a lane address (or sean) not yet read: they wait there, whichever Session works the lane."""
        with self.cond:
            return [m.model_copy() for m in self.state.messages if m.to == to and not m.delivered]

    def deliver(self, to: str, ids: list[int], at: str) -> None:
        with self.cond:
            wanted = set(ids)
            for m in self.state.messages:
                if m.id in wanted and m.to == to and not m.delivered:
                    m.delivered = at
            self._changed()

    def forget(self, session_ids: set[str], address: str | None) -> None:
        """Remove Sessions, and every Message to or from the lane address, from the record."""
        with self.cond:
            for sid in session_ids:
                self.state.sessions.pop(sid, None)
            if address:
                self.state.messages = [m for m in self.state.messages if address not in (m.to, m.sender)]
            self._changed()

    # Issues

    def issue(self, address: str) -> Issue | None:
        with self.cond:
            found = self.state.issues.get(address)
            return found.model_copy(deep=True) if found else None

    def issues(self) -> list[Issue]:
        with self.cond:
            return [i.model_copy(deep=True) for i in self.state.issues.values()]

    def add_issue(self, issue: Issue) -> bool:
        """Add an issue, last in its repo's order, unless its address is taken; False when it is."""
        with self.cond:
            if issue.address in self.state.issues:
                return False
            ranks = [i.rank for i in self.state.issues.values() if i.repo == issue.repo]
            self.state.issues[issue.address] = issue.model_copy(deep=True, update={"rank": max(ranks, default=-1) + 1})
            self._changed()
            return True

    def reorder_issues(self, repo: str, change) -> None:
        """Under the lock, give change the repo's open issues' addresses in order, and rank them as it returns them, first first."""
        with self.cond:
            ordered = sorted((i for i in self.state.issues.values() if i.repo == repo and i.state == IssueState.OPEN), key=lambda i: i.order)
            for rank, address in enumerate(change([i.address for i in ordered])):
                self.state.issues[address].rank = rank
            self._changed()

    def change_issue(self, address: str, change) -> Issue:
        """Apply change to the issue under the lock, so a check and its update (taking it, say) are one step."""
        with self.cond:
            issue = self.state.issues.get(address)
            if not issue:
                raise Unknown(f"no issue {address}")
            working = issue.model_copy(deep=True)
            change(working)
            self.state.issues[address] = working
            self._changed()
            return working.model_copy(deep=True)

    # The catalog's fingerprint and the settings

    def fingerprint_catalog(self, fingerprint: str) -> bool:
        """Record what the catalog is now; True when it changed."""
        with self.cond:
            if fingerprint == self.state.catalog_fingerprint:
                return False
            self.state.catalog_fingerprint = fingerprint
            self._changed()
            return True

    def stored_settings(self) -> dict[str, Any]:
        with self.cond:
            return dict(self.state.settings)

    def set_settings(self, changes: dict[str, Any]) -> None:
        with self.cond:
            self.state.settings.update(changes)
            self._changed()
