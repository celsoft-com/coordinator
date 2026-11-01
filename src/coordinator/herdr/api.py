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


@dataclass(frozen=True)
class Worktree:
    """One checkout of a repo as Herdr lists it: the main checkout or a linked worktree, and the workspace it is open in."""
    path: str
    branch: str | None
    linked: bool
    workspace: str | None

    @classmethod
    def of(cls, raw: dict) -> "Worktree":
        return cls(raw["path"], raw.get("branch"), bool(raw.get("is_linked_worktree")), raw.get("open_workspace_id"))


@dataclass(frozen=True)
class Worktrees:
    """A repo's checkouts, and the workspace its main checkout is open in, if any."""
    repo_root: str
    workspace: str | None
    checkouts: list[Worktree]

    @classmethod
    def of(cls, raw: dict) -> "Worktrees":
        source = raw.get("source") or {}
        return cls(source.get("repo_root", ""), source.get("source_workspace_id"), [Worktree.of(w) for w in raw.get("worktrees", [])])

    def branch(self, name: str) -> Worktree | None:
        return next((w for w in self.checkouts if w.linked and w.branch == name), None)


@dataclass(frozen=True)
class NewWorktree:
    """A worktree Herdr just made: the workspace it opened in, and that workspace's first tab."""
    workspace: str
    tab: str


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

    def create_workspace(self, cwd: str, label: str) -> str:
        """A new unfocused workspace in cwd; its id."""
        return self.transport.call("workspace.create", {"cwd": cwd, "label": label, "focus": False})["workspace"]["workspace_id"]

    def worktrees(self, cwd: str | None = None, workspace: str | None = None) -> Worktrees:
        """A repo's checkouts, found from any folder in it or a workspace open on it (Herdr takes one or the other)."""
        return Worktrees.of(self.transport.call("worktree.list", {"workspace_id": workspace} if workspace else {"cwd": cwd}))

    def create_worktree(self, workspace: str, branch: str, path: str, label: str) -> NewWorktree:
        """A linked worktree of the repo open in workspace, on a new branch, opened in a workspace of its own."""
        made = self.transport.call("worktree.create", {"workspace_id": workspace, "branch": branch, "path": path, "label": label, "focus": False})
        return NewWorktree(made["workspace"]["workspace_id"], made["tab"]["tab_id"])

    def is_bare_shell(self, pane: str) -> bool:
        """Whether the pane runs nothing but its shell: its foreground process group is the shell's own, so no program,
        Claude included, is running in it."""
        info = self.transport.call("pane.process_info", {"pane_id": pane})["process_info"]
        return info.get("foreground_process_group_id") == info.get("shell_pid")

    def remove_worktree(self, workspace: str, force: bool) -> None:
        """Remove the linked worktree open in workspace, its folder included; its branch stays."""
        self.transport.call("worktree.remove", {"workspace_id": workspace, "force": force})

    def close_tab(self, tab: str) -> None:
        self.transport.call("tab.close", {"tab_id": tab})

    def open_worktree(self, workspace: str, path: str, label: str) -> str:
        """An existing worktree of the repo open in workspace, opened in a workspace of its own; that workspace's id."""
        opened = self.transport.call("worktree.open", {"workspace_id": workspace, "path": path, "label": label, "focus": False})
        return opened["workspace"]["workspace_id"]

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
