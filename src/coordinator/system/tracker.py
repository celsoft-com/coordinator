"""Keeping every Session on the bus in step with what Herdr shows in its panes."""

from collections.abc import Callable

from coordinator.bus import Bus
from coordinator.herdr import Herdr, Pane
from coordinator.model import Session, SessionKind, SessionState, now

START_GRACE_SECONDS = 120


class Tracker:
    def __init__(self, bus: Bus, herdr: Herdr):
        self.bus, self.herdr = bus, herdr

    def sync(self, panes: list[Pane]) -> None:
        seen = {self._match(p) for p in panes if p.claude_session}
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
        """The Session running in a pane: a known one by its Claude session, else a new User Session."""
        fields = {"pane": p.id, "workspace": p.workspace, "state": SessionState(p.state.value), "title": p.title}
        known = self.bus.find(claude_session=p.claude_session)
        if known:
            if not known.is_live and known.kind == SessionKind.USER:
                fields["ended"] = None
            self.bus.update_session(known.id, **fields)
            return known.id
        sid = f"user-{p.claude_session[:8]}"
        self.bus.add_session(Session(id=sid, kind=SessionKind.USER, cwd=p.cwd, claude_session=p.claude_session, **fields))
        return sid

    def run(self, stop: Callable[[], bool]) -> None:
        self.herdr.watch(self.sync, stop)
