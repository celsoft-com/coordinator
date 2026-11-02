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


REPO_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*/[A-Za-z0-9][A-Za-z0-9._-]*")


def address(repo: str, lane: str) -> str:
    """A lane address: the repo and the lane, which together name one line of work."""
    return f"{repo}@{lane}"


def parse_address(value: str) -> tuple[str, str]:
    """The repo and lane of a lane address such as seanodell/coordinator@web/login."""
    repo, sep, lane = value.partition("@")
    if not sep or not REPO_PATTERN.fullmatch(repo):
        raise ValueError(f"{value!r} is not a lane address, org/repo@lane")
    return repo, key_ok(lane)


def address_ok(value: str) -> str:
    parse_address(value)
    return value


Address = Annotated[str, AfterValidator(address_ok)]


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
    adopted: bool = False

    @property
    def is_wired(self) -> bool:
        return self.kind == SessionKind.AGENT or self.wired

    @property
    def address(self) -> str | None:
        """Its lane address, org/repo@lane, which Messages and issues use; none for a Session outside a repo."""
        return address(self.repo, self.key) if self.repo else None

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


SLUG_PATTERN = re.compile(r"[a-z0-9][a-z0-9-]{0,39}")


def slug_ok(value: str) -> str:
    if not SLUG_PATTERN.fullmatch(value) or value.endswith("-"):
        raise ValueError("a slug is 1 to 40 lowercase letters, digits, or dashes, such as fix-login")
    return value


def issue_address(repo: str, slug: str) -> str:
    return f"{repo}#{slug}"


def parse_issue(value: str) -> tuple[str, str]:
    """The repo and slug of an issue address such as seanodell/coordinator#fix-login."""
    repo, sep, slug = value.partition("#")
    if not sep or not REPO_PATTERN.fullmatch(repo):
        raise ValueError(f"{value!r} is not an issue, org/repo#slug")
    return repo, slug_ok(slug)


def issue_ok(value: str) -> str:
    parse_issue(value)
    return value


Slug = Annotated[str, AfterValidator(slug_ok)]
IssueAddress = Annotated[str, AfterValidator(issue_ok)]


class IssueState(StrEnum):
    OPEN = "open"
    CLOSED = "closed"


class IssueMove(StrEnum):
    """Where an issue moves in its repo's order of open issues."""
    TOP = "top"
    UP = "up"
    DOWN = "down"


class Note(BaseModel):
    by: str
    at: str = Field(default_factory=now)
    text: str


class Request(BaseModel):
    """A lane asking the issue's live holder to hand it over."""
    by: str
    reason: str
    at: str = Field(default_factory=now)


class Issue(BaseModel):
    """A piece of work in one repo, named by a slug unique in that repo, held by at most one lane of that repo."""
    model_config = ConfigDict(validate_assignment=True)

    repo: str
    slug: Slug
    title: str
    description: str = ""
    state: IssueState = IssueState.OPEN
    opened_by: str
    opened_at: str = Field(default_factory=now)
    rank: int = 0
    holder: Address | None = None
    request: Request | None = None
    comments: list[Note] = Field(default_factory=list)
    closed_by: str | None = None
    closed_at: str | None = None
    closing_note: str | None = None

    @property
    def address(self) -> str:
        return issue_address(self.repo, self.slug)

    @property
    def order(self) -> tuple:
        """Its place among its repo's issues: by rank, then by when it was opened."""
        return self.repo.lower(), self.rank, self.opened_at
