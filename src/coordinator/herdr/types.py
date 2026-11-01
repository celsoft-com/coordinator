"""Herdr's own names, as enums, exactly as its API schema spells them."""

from enum import StrEnum


class AgentState(StrEnum):
    IDLE = "idle"
    WORKING = "working"
    BLOCKED = "blocked"
    DONE = "done"
    UNKNOWN = "unknown"


class EventKind(StrEnum):
    TAB_CREATED = "tab_created"
    TAB_CLOSED = "tab_closed"
    TAB_RENAMED = "tab_renamed"
    TAB_MOVED = "tab_moved"
    TAB_FOCUSED = "tab_focused"
    PANE_CREATED = "pane_created"
    PANE_CLOSED = "pane_closed"
    PANE_UPDATED = "pane_updated"
    PANE_FOCUSED = "pane_focused"
    PANE_MOVED = "pane_moved"
    PANE_OUTPUT_CHANGED = "pane_output_changed"
    PANE_EXITED = "pane_exited"
    PANE_AGENT_DETECTED = "pane_agent_detected"
    PANE_AGENT_STATUS_CHANGED = "pane_agent_status_changed"
    WORKSPACE_CREATED = "workspace_created"
    WORKSPACE_UPDATED = "workspace_updated"
    WORKSPACE_METADATA_UPDATED = "workspace_metadata_updated"
    WORKSPACE_CLOSED = "workspace_closed"
    WORKSPACE_RENAMED = "workspace_renamed"
    WORKSPACE_MOVED = "workspace_moved"
    WORKSPACE_REORDERED = "workspace_reordered"
    WORKSPACE_FOCUSED = "workspace_focused"
    WORKTREE_CREATED = "worktree_created"
    WORKTREE_OPENED = "worktree_opened"
    WORKTREE_REMOVED = "worktree_removed"
    LAYOUT_UPDATED = "layout_updated"

    @property
    def subscription(self) -> str:
        """The name a subscription uses: Herdr spells events pane_closed but subscribes to them as pane.closed."""
        return self.value.replace("_", ".", 1)

    @property
    def per_pane(self) -> bool:
        """Herdr only lets these be heard for one pane at a time."""
        return self in (EventKind.PANE_AGENT_STATUS_CHANGED, EventKind.PANE_OUTPUT_CHANGED)
