"""Starting and stopping agents: each runs in a new Herdr tab, exactly as its Agent Type defines it, in a repo."""

import secrets
import threading
import uuid
from pathlib import Path

from coordinator.agent_types import AgentType
from coordinator.bus import Bus, Unknown, token_hash
from coordinator.herdr import Herdr, HerdrError
from coordinator.launch import Launch, Request, prepare
from coordinator.model import SEAN, Session, SessionKind, SessionState, key_ok, now
from coordinator.system.catalog import Catalogs
from coordinator.system.config import Config
from coordinator.system.errors import Refused


class Launcher:
    def __init__(self, bus: Bus, herdr: Herdr, config: Config, catalogs: Catalogs, types: dict[str, AgentType], state: Path,
                 bus_url: str, launches: bool = True):
        self.bus, self.herdr, self.config, self.catalogs, self.types = bus, herdr, config, catalogs, types
        self.state, self.bus_url, self.launches = state, bus_url, launches

    def start(self, type_name: str, key: str, task: str, parent: str | None, repo: str | None = None) -> str:
        """Start an agent; its id is a new UUID, and its key may repeat, but never twice in one repo, since it names a branch."""
        kind = self._type(type_name)
        key = self._key(key)
        starter = self.bus.session(parent) if parent and parent != SEAN else None
        repo = self._repo(repo, starter)
        self._key_free(key, repo)
        development = self.config.current().development_path
        checkout, cwd = self.catalogs.repos.path(development, repo), self.catalogs.repos.worktree(development, key, repo)
        sid = str(uuid.uuid4())
        parent_label = SEAN if parent == SEAN else f"{starter.key} (Session {starter.id})" if starter else None
        # Sean answers the agents he starts himself from his phone, so they run with Remote Control when his setting says so.
        launch, token = self._prepare(kind, sid, key, task, parent_label, remote_control=parent == SEAN and self.config.current().remote_control_for_sean)
        self.bus.add_session(Session(id=sid, key=key, kind=SessionKind.AGENT, type=kind.name, parent=parent, task=task, repo=repo, cwd=str(cwd),
                                     token=token, catalog_seen=self.bus.catalog_version()))
        if self.launches:
            try:
                # Its own worktree, branch named by its key, made by Herdr from the repo's default-branch workspace.
                self.bus.update_session(sid, pane=self.herdr.launch_in_worktree(str(checkout), repo, key, str(cwd), launch.argv))
            except HerdrError as e:
                self.bus.update_session(sid, ended=now(), state=SessionState.FAILED, status=f"start failed: {e}")
                raise Refused(f"could not start {key}: {e}") from e
        return sid

    def stop(self, sid: str) -> None:
        try:
            target = self.bus.session(sid)
        except Unknown as e:
            raise Refused(str(e)) from e
        if target.kind != SessionKind.AGENT:
            raise Refused(f"{target.key} is a User Session; only agents are stopped through the bus")
        if not target.is_live:
            raise Refused(f"{target.key} ended at {target.ended}")
        if not self.launches or not target.pane:
            self.bus.update_session(sid, ended=now(), state=SessionState.STOPPED)
            return
        threading.Thread(target=self._end, args=(sid, target.pane), daemon=True).start()

    def wire_here(self, type_name: str, key: str, pane: str | None, workspace: str | None, cwd: str) -> Launch:
        """A Session Sean starts himself in his own pane, wired to the bus as an Agent Type with no parent."""
        kind = self._type(type_name)
        key = self._key(key)
        sid = str(uuid.uuid4())
        launch, token = self._prepare(kind, sid, key, None, None, remote_control=True)
        self.bus.add_session(Session(id=sid, key=key, kind=SessionKind.USER, type=kind.name, cwd=cwd, wired=True, pane=pane,
                                     workspace=workspace, token=token, catalog_seen=self.bus.catalog_version()))
        return launch

    @staticmethod
    def _key(key: str) -> str:
        try:
            return key_ok(key)
        except ValueError as e:
            raise Refused(f"key {key!r}: {e}") from e

    def _key_free(self, key: str, repo: str | None) -> None:
        """Two live Sessions may share a key, but not in the same repo, where the key becomes the branch name."""
        clash = self.bus.find(key=key, repo=repo, ended=None)
        if clash:
            raise Refused(f"{key} is already working in {repo} (Session {clash.id}); choose another key")

    def _type(self, type_name: str) -> AgentType:
        kind = self.types.get(type_name)
        if not kind:
            raise Refused(f"unknown Agent Type {type_name!r}; known: {', '.join(self.types)}")
        return kind

    def _repo(self, repo: str | None, starter: Session | None) -> str:
        """The repo an agent works in: the one named, else its starter's own."""
        repo = repo or (starter.repo if starter else None)
        if not repo:
            raise Refused("name the repo to start it in, as org/repo")
        known = self.catalogs.repo_list()
        if repo not in known:
            raise Refused(f"no repo {repo}; known: {', '.join(known) or 'none'}")
        return repo

    def _prepare(self, kind: AgentType, sid: str, key: str, task: str | None, parent: str | None, remote_control: bool) -> tuple[Launch, str]:
        token = secrets.token_urlsafe(32)
        launch = prepare(kind, Request(sid, key, token, self.bus_url, self.state, task, parent, self.catalogs.current().render(changed=False),
                                       remote_control))
        return launch, token_hash(token)

    def _end(self, sid: str, pane: str) -> None:
        try:
            self.herdr.end(pane)
        except HerdrError:
            pass
        self.bus.update_session(sid, ended=now(), state=SessionState.STOPPED)
