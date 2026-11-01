"""The system's records: Sessions and Messages, typed, as the bus keeps them."""

import functools
import re
import subprocess
from datetime import UTC, datetime
from enum import StrEnum
from typing import Annotated, Any

from pydantic import AfterValidator, BaseModel, ConfigDict, Field

from coordinator.paths import now

SEAN = "sean"
BUS = "bus"
KEY_LIMIT = 100


@functools.cache
def is_branch_name(value: str) -> bool:
    """git's own rule for a branch name, asked of git itself."""
    return subprocess.run(["git", "check-ref-format", "--branch", value], capture_output=True).returncode == 0


def key_ok(value: str) -> str:
    """A Session's key labels it, names its Herdr tab, and is used as-is for its worktree branch, so it must be a valid
    branch name; slashes group keys on the page."""
    if not value or len(value) > KEY_LIMIT or value.startswith("-") or not is_branch_name(value):
        raise ValueError(f"a key must be a git branch name of at most {KEY_LIMIT} characters, such as fix-login or web/login")
    return value


Key = Annotated[str, AfterValidator(key_ok)]


def key_from(text: str | None) -> str:
    """A key made from free text, such as a Herdr tab title: spaces and other characters git refuses become dashes."""
    slug = re.sub(r"[^A-Za-z0-9/._-]+", "-", (text or "").strip())
    slug = re.sub(r"/{2,}", "/", re.sub(r"\.{2,}", ".", slug)).strip("-/.")[:KEY_LIMIT].strip("-/.")
    try:
        return key_ok(slug)
    except ValueError:
        return "session"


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
    key: Key = "session"
    kind: SessionKind
    type: str | None = None
    parent: str | None = None
    task: str | None = None
    repo: str | None = None
    cwd: str | None = None
    pane: str | None = None
    workspace: str | None = None
    title: str | None = None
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
