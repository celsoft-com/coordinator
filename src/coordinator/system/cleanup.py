"""Cleaning up a Session, fully or in part: stop its Claude, close its pane, delete its worktree and branch, and forget its
lane. Steps run in that order whatever is chosen, and nothing is refused just because it loses work: the preview says what would be lost."""

import threading
from enum import StrEnum
from pathlib import Path

from pydantic import BaseModel

from coordinator import log
from coordinator.bus import Bus
from coordinator.herdr import Herdr, HerdrError
from coordinator.model import BUS, SEAN, Session, SessionKind, SessionState, now
from coordinator.system.errors import Refused
from coordinator.system.issues import Issues
from coordinator.system.launcher import Launcher

LOG = log.get("cleanup")


class Step(StrEnum):
    """In the order they run."""
    STOP = "stop"
    CLOSE = "close"
    WORKTREE = "worktree"
    BRANCH = "branch"
    FORGET = "forget"


LABELS = {Step.STOP: "Stop Claude", Step.CLOSE: "Close its tab", Step.WORKTREE: "Delete the worktree", Step.BRANCH: "Delete the branch",
          Step.FORGET: "Forget it"}
NOT_BY_DEFAULT = {Step.BRANCH}


class Preview(BaseModel):
    """What can be cleaned up for a Session, which steps are ticked to start with, and what deleting would lose."""
    session: str
    label: str
    steps: list[dict]
    changes: list[str]
    unpushed: list[str]


class Cleanup:
    def __init__(self, bus: Bus, herdr: Herdr, launcher: Launcher, issues: Issues):
        self.bus, self.herdr, self.launcher, self.issues = bus, herdr, launcher, issues

    def preview(self, sid: str) -> Preview:
        s = self._session(sid)
        steps = self.steps_for(s)
        has_lane = s.kind == SessionKind.AGENT and s.repo
        return Preview(session=s.id, label=s.address or s.key,
                       steps=[{"step": step, "label": LABELS[step], "ticked": step not in NOT_BY_DEFAULT} for step in steps],
                       changes=self.launcher.catalogs.repos.changes(Path(s.cwd)) if has_lane and s.cwd else [],
                       unpushed=self.launcher.catalogs.repos.unpushed(self.launcher.config.current().development_path, s.repo, s.key) if has_lane else [])

    @staticmethod
    def steps_for(s: Session) -> list[Step]:
        if s.kind == SessionKind.AGENT and s.repo:
            return list(Step)
        return [Step.STOP, Step.CLOSE, Step.FORGET]

    def run(self, sid: str, chosen: list[str], wait: bool = False) -> dict:
        s = self._session(sid)
        try:
            steps = [step for step in self.steps_for(s) if step in {Step(c) for c in chosen}]
        except ValueError as e:
            raise Refused(f"unknown cleanup step: {e}") from e
        if not steps:
            raise Refused("choose at least one cleanup step")
        if wait:
            self._run(s, steps)
        else:
            threading.Thread(target=self._run, args=(s, steps), daemon=True).start()
        return {"cleaning": s.address or s.id, "steps": [str(step) for step in steps]}

    def _run(self, s: Session, steps: list[Step]) -> None:
        # Only the pane Herdr says runs this very Session: a stored pane id may since hold another Claude, even this one's cleaner.
        pane = self.herdr.running(s.id) if self.launcher.launches else None
        for step in steps:
            try:
                getattr(self, f"_{step}")(s, pane.id if pane else None)
            except (HerdrError, OSError) as e:
                LOG.warning("cleaning up %s, %s failed: %s", s.address or s.id, LABELS[step], e)
                if step != Step.FORGET and self.bus.find(id=s.id):
                    self.bus.update_session(s.id, status=f"cleanup stopped at {LABELS[step]}: {e}")
                return

    def _stop(self, s: Session, pane: str | None) -> None:
        if pane:
            self.herdr.end(pane, close=False)
        if self.bus.find(id=s.id) and self.bus.session(s.id).is_live:
            self.bus.update_session(s.id, ended=now(), state=SessionState.STOPPED)

    def _close(self, s: Session, pane: str | None) -> None:
        if pane:
            self.herdr.close(pane)

    def _worktree(self, s: Session, pane: str | None) -> None:
        if self.launcher.launches:
            self.herdr.remove_worktree(str(self.launcher.checkout(s.repo)), s.repo, s.key, force=True)

    def _branch(self, s: Session, pane: str | None) -> None:
        self.launcher.catalogs.repos.delete_branch(self.launcher.config.current().development_path, s.repo, s.key)

    def _forget(self, s: Session, pane: str | None) -> None:
        """Release the issues the lane holds, tell every lane it exchanged messages with, then remove it and its messages. An
        older Session of a lane a newer one holds is only its own record: the lane, its messages, and its issues stay."""
        address = s.address
        if address and any(o.id != s.id and o.started > s.started for o in self.bus.sessions() if o.address == address):
            self.bus.forget({s.id}, None)
            return
        if address:
            for issue in self.issues.find(holder=address):
                self.issues.release(address, issue.address)
            others = {m.sender for m in self.bus.snapshot().messages if m.to == address} | \
                     {m.to for m in self.bus.snapshot().messages if m.sender == address}
            for lane in sorted(others - {address, SEAN, BUS}):
                self.bus.record(BUS, lane, "message", {"to": lane, "text": f"Sean cleaned up the lane {address} and removed it: messages to it "
                                                                            "are refused now, and its messages are gone."})
        ids = {x.id for x in self.bus.sessions() if (address and x.address == address)} | {s.id}
        if s.kind == SessionKind.USER:
            # One of Sean's own Claudes may still run in Herdr; forgetting it keeps the tracker from recording it again.
            self.bus.ignore(s.id)
        self.bus.forget(ids, address)

    def _session(self, sid: str) -> Session:
        found = self.bus.find(id=sid)
        if not found:
            raise Refused(f"no Session {sid}")
        return found
