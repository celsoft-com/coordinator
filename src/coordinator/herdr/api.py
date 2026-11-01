"""Herdr's API, typed: one method per call the system makes, and subscriptions that yield typed Events."""

from dataclasses import dataclass, field

from collections.abc import Callable, Iterator

from coordinator.herdr.pane import Pane
from coordinator.herdr.transport import HerdrError, Transport
from coordinator.herdr.types import EventKind


@dataclass(frozen=True)
class Subscription:
    """An event kind to hear, for every pane, or for one pane where Herdr requires it."""
    kind: EventKind
    pane: str | None = None

    def __post_init__(self):
        if self.kind.per_pane and not self.pane:
            raise ValueError(f"{self.kind} is heard for one pane at a time")

    def wire(self) -> dict:
        return {"type": self.kind.subscription, **({"pane_id": self.pane} if self.pane else {})}


@dataclass(frozen=True)
class Event:
    """One Herdr event: its kind (pane_closed, pane_agent_status_changed, ...), the pane and workspace it is about, and its data."""
    kind: EventKind
    pane: str | None = None
    workspace: str | None = None
    data: dict = field(default_factory=dict)

    @classmethod
    def of(cls, envelope: dict) -> "Event":
        data = envelope.get("data", {})
        pane = data.get("pane_id") or (data.get("pane") or {}).get("pane_id")
        workspace = data.get("workspace_id") or (data.get("pane") or {}).get("workspace_id")
        return cls(EventKind(envelope["event"]), pane, workspace, data)


class HerdrApi:
    def __init__(self, transport: Transport | None = None):
        self.transport = transport or Transport()

    def panes(self) -> list[Pane]:
        return [Pane.of(raw) for raw in self.transport.call("pane.list", {}).get("panes", [])]

    def create_tab(self, workspace: str | None, cwd: str, label: str) -> str:
        """A new tab, unfocused; its first pane's id."""
        tab = self.transport.call("tab.create", {"workspace_id": workspace, "cwd": cwd, "label": label, "focus": False})
        pane = (tab.get("root_pane") or {}).get("pane_id")
        if not pane:
            raise HerdrError(f"tab.create gave no pane: {tab}")
        return pane

    def send_input(self, pane: str, text: str = "", keys: tuple[str, ...] = ()) -> None:
        self.transport.call("pane.send_input", {"pane_id": pane, "text": text, "keys": list(keys)})

    def send_keys(self, pane: str, *keys: str) -> None:
        self.transport.call("pane.send_keys", {"pane_id": pane, "keys": list(keys)})

    def close_pane(self, pane: str) -> None:
        self.transport.call("pane.close", {"pane_id": pane})

    def prompt_agent(self, pane: str, text: str) -> None:
        """Herdr refuses (agent_blocked) while the agent is on a Dialog, before typing anything."""
        self.transport.call("agent.prompt", {"target": pane, "text": text})

    def subscribe(self, subscriptions: list[Subscription], stop: Callable[[], bool]) -> Iterator[Event]:
        """Each Event for the subscriptions, until Herdr hangs up or stop() is true."""
        for message in self.transport.stream("events.subscribe", {"subscriptions": [s.wire() for s in subscriptions]}, stop):
            if message.get("event") in EventKind:
                yield Event.of(message)
