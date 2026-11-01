"""The Herdr layer, the only code that knows Herdr, in three layers: the socket transport, the typed API of calls and
events, and the services the system uses. Everything goes through Herdr's socket API, never the herdr command."""

import os

from coordinator.herdr.api import Event, HerdrApi, Subscription, Worktree, Worktrees
from coordinator.herdr.integration import claude_hooks
from coordinator.herdr.pane import Pane
from coordinator.herdr.service import Herdr, WorktreeBusy
from coordinator.herdr.transport import HerdrError, Transport
from coordinator.herdr.types import AgentState, EventKind

__all__ = ["AgentState", "Event", "EventKind", "Herdr", "HerdrApi", "HerdrError", "Pane", "Subscription", "Transport", "Worktree", "WorktreeBusy", "Worktrees", "claude_hooks", "here"]


def here() -> tuple[str | None, str | None]:
    """The Herdr pane and workspace this process runs in."""
    return os.environ.get("HERDR_PANE_ID"), os.environ.get("HERDR_WORKSPACE_ID")
