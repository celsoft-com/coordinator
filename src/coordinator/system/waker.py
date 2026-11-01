"""Wake-Ups: one short line typed into each idle wired Session with unread Messages, through Herdr, which refuses while a Dialog is open."""

import time
from collections.abc import Callable

from coordinator import log
from coordinator.bus import Bus
from coordinator.herdr import Herdr
from coordinator.model import SessionState
from coordinator.system.config import Config

EVERY_SECONDS = 3
LOG = log.get("waker")
AT_REST = (SessionState.IDLE, SessionState.DONE)


class Waker:
    def __init__(self, bus: Bus, herdr: Herdr, config: Config):
        self.bus, self.herdr, self.config = bus, herdr, config
        self.woken: dict[str, float] = {}

    def step(self) -> list[str]:
        retry = self.config.current().wake_retry_seconds
        woken = []
        for s in self.bus.sessions():
            if not (s.is_wired and s.is_live and s.pane and s.state in AT_REST):
                continue
            pending = self.bus.pending(s.id)
            if not pending or time.time() - self.woken.get(s.id, 0) < retry:
                continue
            senders = ", ".join(sorted({self.bus.key_of(m.sender) for m in pending}))
            if self.herdr.wake(s.pane, f"BUS: {len(pending)} new from {senders}. Read them with the bus send tool, type read."):
                self.woken[s.id] = time.time()
                woken.append(s.id)
        return woken

    def read(self, sid: str) -> None:
        """The Session read its Messages, so the next one wakes it at once."""
        self.woken.pop(sid, None)

    def run(self, stop: Callable[[], bool]) -> None:
        while not stop():
            try:
                self.step()
            except Exception:
                LOG.exception("a Wake-Up pass failed")
            time.sleep(EVERY_SECONDS)
