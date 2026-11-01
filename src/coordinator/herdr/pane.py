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
    tab: str | None = None

    @classmethod
    def of(cls, raw: dict) -> "Pane":
        session = (raw.get("agent_session") or {}).get("value") if raw.get("agent") == "claude" else None
        return cls(id=raw["pane_id"], workspace=raw.get("workspace_id"), cwd=raw.get("cwd"), title=raw.get("terminal_title_stripped") or None,
                   claude_session=session, state=AgentState(raw.get("agent_status") or AgentState.UNKNOWN), tab=raw.get("tab_id"))
