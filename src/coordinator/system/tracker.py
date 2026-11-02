"""Keeping every Session on the bus in step with what Herdr shows in its panes. Only a Claude working in a worktree under the
development folder's worktrees is the bus's concern; Sean's other Claudes are never recorded."""

from collections.abc import Callable
from pathlib import Path

from coordinator.bus import Bus
from coordinator.herdr import Herdr, Pane
from coordinator.model import Session, SessionKind, SessionState, key_from, now
from coordinator.system.config import Config

START_GRACE_SECONDS = 120


class Tracker:
    def __init__(self, bus: Bus, herdr: Herdr, config: Config):
        self.bus, self.herdr, self.config = bus, herdr, config

    def in_scope(self, cwd: str | None) -> bool:
        """A folder inside a worktree under the development folder's worktrees."""
        return bool(cwd) and Path(cwd).resolve().is_relative_to((self.config.current().development_path / "worktrees").resolve())

    def sync(self, panes: list[Pane]) -> None:
        for s in self.bus.sessions():
            if s.kind == SessionKind.USER and not self.in_scope(s.cwd):
                self.bus.forget({s.id}, None)
        seen = {self._match(p) for p in panes if p.claude_session and (self.bus.find(id=p.claude_session) or self.in_scope(p.cwd))}
        open_panes = {p.id for p in panes}
        for s in self.bus.sessions():
            if s.id in seen or not s.is_live:
                continue
            if s.kind == SessionKind.AGENT and s.pane in open_panes:
                # Its tab is still open but Herdr sees no Claude in it yet, for example on a screen before Claude's prompt.
                self.bus.update_session(s.id, state=SessionState.STARTING)
            elif not (s.state == SessionState.STARTING and s.age_seconds() < START_GRACE_SECONDS):
                self.bus.update_session(s.id, state=SessionState.GONE, ended=now())

    def _match(self, p: Pane) -> str:
        """The Session running in a pane, by its Claude session id, which is also its id on the bus; else a new User Session."""
        fields = {"pane": p.id, "workspace": p.workspace, "state": SessionState(p.state.value), "title": p.title}
        known = self.bus.find(id=p.claude_session)
        if known:
            # Running again in Herdr means live again: Sean resumed his own, or one of our agents was brought back.
            if not known.is_live:
                fields["ended"] = None
            self.bus.update_session(known.id, **fields)
        else:
            self.bus.add_session(Session(id=p.claude_session, key=key_from(p.title), kind=SessionKind.USER, cwd=p.cwd, **fields))
        return p.claude_session

    def run(self, stop: Callable[[], bool]) -> None:
        self.herdr.watch(self.sync, stop)
