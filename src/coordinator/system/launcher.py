"""Starting and stopping agents: each runs in a new Herdr tab, exactly as its Agent Type defines it, in a repo."""

import secrets
import threading
from pathlib import Path

from coordinator.agent_types import AgentType
from coordinator.bus import Bus, Unknown, token_hash
from coordinator.herdr import Herdr, HerdrError
from coordinator.launch import Launch, Request, prepare
from coordinator.model import SEAN, Session, SessionKind, SessionState, now
from coordinator.system.catalog import Catalogs
from coordinator.system.config import Config
from coordinator.system.errors import Refused


class Launcher:
    def __init__(self, bus: Bus, herdr: Herdr, config: Config, catalogs: Catalogs, types: dict[str, AgentType], state: Path,
                 bus_url: str, workspace: str | None = None, launches: bool = True):
        self.bus, self.herdr, self.config, self.catalogs, self.types = bus, herdr, config, catalogs, types
        self.state, self.bus_url, self.workspace, self.launches = state, bus_url, workspace, launches

    def start(self, type_name: str, task: str, parent: str | None, repo: str | None = None) -> str:
        kind = self._type(type_name)
        starter = self.bus.session(parent) if parent and parent != SEAN else None
        repo, cwd = self._place(repo, starter)
        name = self.bus.next_name(kind.name)
        # Sean answers the agents he starts himself from his phone, so they run with Remote Control when his setting says so.
        launch, token = self._prepare(kind, name, task, parent, remote_control=parent == SEAN and self.config.current().remote_control_for_sean)
        workspace = (starter.workspace if starter else None) or self.workspace
        self.bus.add_session(Session(id=name, kind=SessionKind.AGENT, type=kind.name, parent=parent, task=task, repo=repo, cwd=cwd,
                                     claude_session=launch.claude_session, token=token, workspace=workspace,
                                     catalog_seen=self.bus.catalog_version()))
        if self.launches:
            try:
                self.bus.update_session(name, pane=self.herdr.launch(workspace, cwd, name, launch.argv))
            except HerdrError as e:
                self.bus.update_session(name, ended=now(), state=SessionState.FAILED, status=f"start failed: {e}")
                raise Refused(f"could not start {name}: {e}") from e
        return name

    def stop(self, name: str) -> None:
        try:
            target = self.bus.session(name)
        except Unknown as e:
            raise Refused(str(e)) from e
        if target.kind != SessionKind.AGENT:
            raise Refused(f"{name} is a User Session; only agents are stopped through the bus")
        if not target.is_live:
            raise Refused(f"{name} ended at {target.ended}")
        if not self.launches or not target.pane:
            self.bus.update_session(name, ended=now(), state=SessionState.STOPPED)
            return
        threading.Thread(target=self._end, args=(name, target.pane), daemon=True).start()

    def wire_here(self, type_name: str, pane: str | None, workspace: str | None, cwd: str) -> Launch:
        """A Session Sean starts himself in his own pane, wired to the bus as an Agent Type with no parent."""
        kind = self._type(type_name)
        name = self.bus.next_name(SEAN)
        launch, token = self._prepare(kind, name, None, None, remote_control=True)
        self.bus.add_session(Session(id=name, kind=SessionKind.USER, type=kind.name, cwd=cwd, wired=True, pane=pane, workspace=workspace,
                                     claude_session=launch.claude_session, token=token, catalog_seen=self.bus.catalog_version()))
        return launch

    def _type(self, type_name: str) -> AgentType:
        kind = self.types.get(type_name)
        if not kind:
            raise Refused(f"unknown Agent Type {type_name!r}; known: {', '.join(self.types)}")
        return kind

    def _place(self, repo: str | None, starter: Session | None) -> tuple[str | None, str]:
        """The repo and folder an agent starts in: the one named, else its starter's own."""
        if repo:
            known = self.catalogs.repo_list()
            if repo not in known:
                raise Refused(f"no repo {repo}; known: {', '.join(known) or 'none'}")
            return repo, str(self.catalogs.repos.path(self.config.current().development_path, repo))
        if starter and starter.cwd:
            return starter.repo, starter.cwd
        raise Refused("name the repo to start it in, as org/repo")

    def _prepare(self, kind: AgentType, name: str, task: str | None, parent: str | None, remote_control: bool) -> tuple[Launch, str]:
        token = secrets.token_urlsafe(32)
        launch = prepare(kind, Request(name, token, self.bus_url, self.state, task, parent, self.catalogs.current().render(changed=False),
                                       remote_control))
        return launch, token_hash(token)

    def _end(self, name: str, pane: str) -> None:
        try:
            self.herdr.end(pane)
        except HerdrError:
            pass
        self.bus.update_session(name, ended=now(), state=SessionState.STOPPED)
