"""Keeping every Session on the bus in step with what Herdr shows in its panes. Only Sessions the server started are its
concern, found by their Claude session id; a Claude it did not start is never recorded."""

from collections.abc import Callable

from coordinator.bus import Bus
from coordinator.herdr import Herdr, Pane
from coordinator.model import SessionState, now

START_GRACE_SECONDS = 120


class Tracker:
    def __init__(self, bus: Bus, herdr: Herdr):
        self.bus, self.herdr = bus, herdr

    def sync(self, panes: list[Pane]) -> None:
        seen = {self._match(p) for p in panes if p.claude_session and self.bus.find(id=p.claude_session)}
        open_panes = {p.id for p in panes}
        for s in self.bus.sessions():
            if s.id in seen or not s.is_live:
                continue
            if s.pane in open_panes:
                # Its tab is still open but Herdr sees no Claude in it yet, for example on a screen before Claude's prompt.
                self.bus.update_session(s.id, state=SessionState.STARTING)
            elif not (s.state == SessionState.STARTING and s.age_seconds() < START_GRACE_SECONDS):
                self.bus.update_session(s.id, state=SessionState.GONE, ended=now())

    def _match(self, p: Pane) -> str:
        """Bring the Session running in a pane up to date; running again in Herdr means live again, as when one was brought back."""
        fields = {"pane": p.id, "workspace": p.workspace, "state": SessionState(p.state.value)}
        if not self.bus.find(id=p.claude_session).is_live:
            fields["ended"] = None
        self.bus.update_session(p.claude_session, **fields)
        return p.claude_session

    def run(self, stop: Callable[[], bool]) -> None:
        self.herdr.watch(self.sync, stop)
