"""Keeping every Session on the bus in step with what Herdr shows in its panes."""

from collections.abc import Callable

from coordinator.bus import Bus
from coordinator.herdr import Herdr, Pane
from coordinator.model import Session, SessionKind, SessionState, key_from, now

START_GRACE_SECONDS = 120


class Tracker:
    def __init__(self, bus: Bus, herdr: Herdr):
        self.bus, self.herdr = bus, herdr

    def sync(self, panes: list[Pane]) -> None:
        ignored = self.bus.ignored()
        seen = {self._match(p) for p in panes if p.claude_session and p.claude_session not in ignored}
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
