"""One Herdr pane in the system's terms."""

from dataclasses import dataclass

from coordinator.herdr.types import AgentState


@dataclass(frozen=True)
class Pane:
    """claude_session is set only while a Claude Session runs in the pane; state is Herdr's word for it."""
    id: str
    workspace: str | None = None
    cwd: str | None = None
    title: str | None = None
    claude_session: str | None = None
    state: AgentState = AgentState.UNKNOWN

    @classmethod
    def of(cls, raw: dict) -> "Pane":
        session = (raw.get("agent_session") or {}).get("value") if raw.get("agent") == "claude" else None
        return cls(raw["pane_id"], raw.get("workspace_id"), raw.get("cwd"), raw.get("terminal_title_stripped") or None,
                   session, AgentState(raw.get("agent_status") or AgentState.UNKNOWN))
