"""The system's records: Sessions and Messages, typed, as the bus keeps them."""

from datetime import UTC, datetime
from enum import StrEnum
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from coordinator.paths import now

SEAN = "sean"
BUS = "bus"


class SessionKind(StrEnum):
    USER = "user"
    AGENT = "agent"


class SessionState(StrEnum):
    """Herdr's word for the Session's pane while it runs; starting before Claude shows in it; how it ended once ended."""
    STARTING = "starting"
    IDLE = "idle"
    WORKING = "working"
    BLOCKED = "blocked"
    DONE = "done"
    UNKNOWN = "unknown"
    GONE = "gone"
    STOPPED = "stopped"
    FAILED = "failed"


class Session(BaseModel):
    model_config = ConfigDict(validate_assignment=True, extra="ignore")

    id: str
    kind: SessionKind
    type: str | None = None
    parent: str | None = None
    task: str | None = None
    repo: str | None = None
    cwd: str | None = None
    pane: str | None = None
    workspace: str | None = None
    title: str | None = None
    claude_session: str | None = None
    token: str | None = None
    wired: bool = False
    state: SessionState = SessionState.STARTING
    status: str | None = None
    status_at: str | None = None
    started: str = Field(default_factory=now)
    ended: str | None = None
    catalog_seen: int = 0

    @property
    def is_wired(self) -> bool:
        return self.kind == SessionKind.AGENT or self.wired

    @property
    def is_live(self) -> bool:
        return self.ended is None

    def age_seconds(self) -> float:
        return (datetime.now(UTC) - datetime.fromisoformat(self.started)).total_seconds()


class Message(BaseModel):
    model_config = ConfigDict(populate_by_name=True, extra="ignore")

    id: int
    at: str = Field(default_factory=now)
    sender: str = Field(alias="from")
    to: str
    type: str
    body: dict[str, Any]
    delivered: str | None = None
    started: str | None = None
