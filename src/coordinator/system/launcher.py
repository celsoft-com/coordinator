"""Starting and stopping agents: each works in a lane, its own worktree of a repo on the branch its lane names, exactly as
its Agent Type defines it."""

import secrets
import subprocess
import threading
import uuid
from pathlib import Path

from coordinator import log
from coordinator.agent_types import AgentType
from coordinator.bus import Bus, token_hash
from coordinator.herdr import Herdr, HerdrError
from coordinator.launch import Launch, Request, prepare
from coordinator.model import SEAN, Session, SessionKind, SessionState, address, key_ok, now
from coordinator.system.catalog import Catalogs
from coordinator.system.config import Config
from coordinator.system.errors import Refused

LOG = log.get("launcher")


class Launcher:
    def __init__(self, bus: Bus, herdr: Herdr, config: Config, catalogs: Catalogs, types: dict[str, AgentType], state: Path,
                 bus_url: str, launches: bool = True):
        self.bus, self.herdr, self.config, self.catalogs, self.types = bus, herdr, config, catalogs, types
        self.state, self.bus_url, self.launches = state, bus_url, launches

    def start(self, type_name: str, lane: str, task: str, parent: str, repo: str | None = None) -> Session:
        """Start an agent in a new lane: repo plus lane, unique among live agents, since the lane names its branch."""
        kind = self._type(type_name)
        lane = self._lane(lane)
        starter = self.bus.live_at(parent) if parent != SEAN else None
        repo = self._repo(repo or (starter.repo if starter else None))
        self._free(address(repo, lane))
        session = Session(id=str(uuid.uuid4()), key=lane, kind=SessionKind.AGENT, type=kind.name, parent=parent, task=task, repo=repo,
                          cwd=str(self.worktree(repo, lane)))
        launch, token = self.prepare(kind, session, resume=False)
        self.bus.add_session(session.model_copy(update={"token": token}))
        if self.launches:
            try:
                pane = self.herdr.launch_in_worktree(str(self.checkout(repo)), repo, lane, session.cwd, launch.command)
                self.bus.update_session(session.id, pane=pane)
            except HerdrError as e:
                self.failed(session, e)
        return self.bus.session(session.id)

    def adopt(self, type_name: str, lane: str, task: str, parent: str, repo: str) -> Session:
        """Record a worktree already at its lane's place, on its lane's branch, as a lane with no agent running."""
        kind, lane, repo = self._type(type_name), self._lane(lane), self._repo(repo)
        lane_address = address(repo, lane)
        if self.bus.lane(lane_address):
            raise Refused(f"the bus already knows {lane_address}")
        path = self.worktree(repo, lane)
        branch = subprocess.run(["git", "-C", str(path), "rev-parse", "--abbrev-ref", "HEAD"], capture_output=True, text=True)
        if branch.returncode or branch.stdout.strip() != lane:
            raise Refused(f"no worktree of {repo} on branch {lane} at {path}")
        return self.bus.add_session(Session(id=str(uuid.uuid4()), key=lane, kind=SessionKind.AGENT, type=kind.name, parent=parent, task=task,
                                            repo=repo, cwd=str(path), state=SessionState.STOPPED, ended=now(), adopted=True))

    def stop(self, lane_address: str) -> None:
        target = self.bus.live_at(lane_address)
        if not target:
            raise Refused(f"no agent is running at {lane_address}")
        if target.kind != SessionKind.AGENT:
            raise Refused(f"{lane_address} is one of Sean's own Sessions; only agents are stopped through the bus")
        pane = self.herdr.running(target.id) if self.launches else None
        if not pane:
            self.bus.update_session(target.id, ended=now(), state=SessionState.STOPPED)
            return
        threading.Thread(target=self._end, args=(target.id, pane.id), daemon=True).start()

    # What starting and bringing a lane back up share

    def prepare(self, kind: AgentType, session: Session, resume: bool, note: str | None = None) -> tuple[Launch, str]:
        """Write the Session's launch files and claude command; its token, hashed for the bus."""
        token = secrets.token_urlsafe(32)
        # Sean answers the agents he starts himself from his phone, so they run with Remote Control when his setting says so.
        remote = session.parent == SEAN and self.config.current().remote_control_for_sean
        task = f"{note}\n\nYour task was: {session.task}" if note else session.task
        launch = prepare(kind, Request(session.id, session.key, token, self.bus_url, self.state, task, session.parent,
                                       self.catalogs.current().render(changed=False), remote, resume, session.repo, session.cwd))
        return launch, token_hash(token)

    def failed(self, session: Session, error: Exception) -> None:
        LOG.warning("start of %s failed: %s", session.address, error)
        self.bus.update_session(session.id, ended=now(), state=SessionState.FAILED, status=f"start failed: {error}")
        raise Refused(f"could not start {session.address}: {error}") from error

    def type_of(self, session: Session) -> AgentType:
        return self._type(session.type)

    def checkout(self, repo: str) -> Path:
        return self.catalogs.repos.path(self.config.current().development_path, repo)

    def worktree(self, repo: str, lane: str) -> Path:
        return self.catalogs.repos.worktree(self.config.current().development_path, lane, repo)

    def _type(self, type_name: str | None) -> AgentType:
        kind = self.types.get(type_name or "")
        if not kind:
            raise Refused(f"unknown Agent Type {type_name!r}; known: {', '.join(self.types)}")
        return kind

    @staticmethod
    def _lane(lane: str) -> str:
        try:
            return key_ok(lane)
        except ValueError as e:
            raise Refused(f"lane {lane!r}: {e}") from e

    def _repo(self, repo: str | None) -> str:
        if not repo:
            raise Refused("name the repo to start it in, as org/repo")
        known = self.catalogs.repo_list()
        if repo not in known:
            raise Refused(f"no repo {repo}; known: {', '.join(known) or 'none'}")
        if not self.catalogs.repos.has_commits(self.config.current().development_path, repo):
            raise Refused(f"{repo} has no commits yet, so there is no branch to make a worktree from; commit to it first")
        return repo

    def _free(self, lane_address: str) -> None:
        """A lane has at most one live agent, since it is a branch and its worktree."""
        clash = self.bus.live_at(lane_address)
        if clash:
            raise Refused(f"{lane_address} already has an agent running (Session {clash.id}); choose another lane")

    def _end(self, sid: str, pane: str) -> None:
        try:
            self.herdr.end(pane)
        except HerdrError:
            pass
        self.bus.update_session(sid, ended=now(), state=SessionState.STOPPED)
