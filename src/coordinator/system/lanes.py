"""Lanes: a lane address names one line of work that outlasts any one Session. The bus brings a lane it knows back up when a
Message or a resume needs it, taking the first step that works."""

import threading
import uuid
from collections.abc import Callable

from coordinator import log
from coordinator.bus import Bus
from coordinator.herdr import Herdr, HerdrError
from coordinator.model import Session, SessionState, now
from coordinator.system.errors import Refused
from coordinator.system.launcher import Launcher

LOG = log.get("lanes")
ADOPTED = ("You were given this lane: its worktree and branch already existed before the bus knew it, and no agent has worked it on "
           "the bus. Work out where things stand from the branch, its commits, and the worktree, then carry on.")
RESTARTED = ("You were restarted in your lane: the agent before you in this worktree ended and its conversation could not be "
             "resumed. Work out where things stand from the branch, its commits, and the worktree, then carry on.")


class Lanes:
    def __init__(self, bus: Bus, herdr: Herdr, launcher: Launcher):
        self.bus, self.herdr, self.launcher = bus, herdr, launcher
        self.busy: set[str] = set()
        self.lock = threading.Lock()

    def known(self, lane_address: str) -> Session:
        last = self.bus.lane(lane_address)
        if not last:
            raise Refused(f"the bus has no record of the lane {lane_address}")
        return last

    def bring_up(self, lane_address: str, wait: bool = False) -> None:
        """Bring a known lane with no live agent back up, in the background unless wait; refused for a lane never known."""
        last = self.known(lane_address)
        if self.bus.live_at(lane_address) or not self.launcher.launches:
            return
        with self.lock:
            if lane_address in self.busy:
                return
            self.busy.add(lane_address)
        if wait:
            self._run(last)
        else:
            threading.Thread(target=self._run, args=(last,), daemon=True).start()

    def _run(self, last: Session) -> None:
        try:
            for step in self.steps():
                try:
                    if step(last):
                        LOG.info("%s is back up: %s", last.address, step.__name__)
                        return
                except (HerdrError, OSError, Refused) as e:
                    LOG.warning("bringing %s back up, %s failed: %s", last.address, step.__name__, e)
            LOG.warning("could not bring %s back up", last.address)
        finally:
            with self.lock:
                self.busy.discard(last.address)

    def steps(self) -> list[Callable[[Session], bool]]:
        """In order, each tried only when the one before did not bring the lane up."""
        return [self.reconnect, self.resume, self.fresh]

    def reconnect(self, last: Session) -> bool:
        """Its Claude Session is still running somewhere in Herdr: it is simply ours again."""
        pane = self.herdr.running(last.id)
        if pane:
            self.bus.update_session(last.id, ended=None, pane=pane.id, state=SessionState(pane.state.value))
        return bool(pane)

    def resume(self, last: Session) -> bool:
        """Its own conversation, resumed in its worktree: an empty pane there, else a new tab. An adopted lane has none."""
        if last.adopted:
            return False
        launch, token = self.launcher.prepare(self.launcher.type_of(last), last, resume=True)
        self.bus.update_session(last.id, token=token, ended=None, state=SessionState.STARTING, status=None)
        return self._started(last, launch.command, last.id)

    def fresh(self, last: Session) -> bool:
        """A new Claude Session in the lane, told it was restarted and to work out where things stand. Recreates the worktree
        from its branch, and clones the repo first, when either is gone."""
        development = self.launcher.config.current().development_path
        if not (self.launcher.checkout(last.repo) / ".git").is_dir():
            self.launcher.catalogs.repos.clone(development, last.repo)
        if self.bus.session(last.id).is_live:
            self.bus.update_session(last.id, ended=now(), state=SessionState.GONE)
        if last.adopted:
            self.bus.forget({last.id}, None)
        session = last.model_copy(update={"id": str(uuid.uuid4()), "ended": None, "state": SessionState.STARTING, "status": None,
                                          "pane": None, "started": now(), "adopted": False})
        launch, token = self.launcher.prepare(self.launcher.type_of(session), session, resume=False, note=ADOPTED if last.adopted else RESTARTED)
        self.bus.add_session(session.model_copy(update={"token": token}))
        return self._started(session, launch.command, session.id)

    def _started(self, session: Session, argv: list[str], claude_session: str) -> bool:
        pane = self.herdr.relaunch_in_worktree(str(self.launcher.checkout(session.repo)), session.repo, session.key, session.cwd, argv,
                                               ours=frozenset({session.id}))
        self.bus.update_session(session.id, pane=pane)
        if self.herdr.wait_for(pane, claude_session):
            return True
        self.bus.update_session(session.id, ended=now(), state=SessionState.FAILED, status="did not come up")
        return False
