"""What the system asks of Herdr, in its own terms: what is in each pane, launching a command in a new tab, waking or
ending the agent in a pane, and watching for changes. Built only on the typed API."""

import shlex
import time
from collections.abc import Callable

from coordinator.herdr.api import HerdrApi, Subscription
from coordinator.herdr.pane import Pane
from coordinator.herdr.transport import HerdrError
from coordinator.herdr.types import EventKind as K

END_SECONDS = 20
RESYNC_SECONDS = 10
CHANGES = (K.PANE_CREATED, K.PANE_CLOSED, K.PANE_UPDATED, K.PANE_EXITED, K.PANE_AGENT_DETECTED, K.TAB_CREATED, K.TAB_CLOSED)


class Herdr:
    def __init__(self, api: HerdrApi | None = None):
        self.api = api or HerdrApi()

    def panes(self) -> list[Pane]:
        return self.api.panes()

    def launch(self, workspace: str | None, cwd: str, label: str, argv: list[str]) -> str:
        """Open a tab in the workspace, run the command there from cwd, and return its pane."""
        pane = self.api.create_tab(workspace, cwd, label)
        self.api.send_input(pane, f"cd {shlex.quote(cwd)} && {shlex.join(argv)}", ("Enter",))
        return pane

    def wake(self, pane: str, text: str) -> bool:
        """Submit text to the agent in a pane; False when Herdr refuses, as it does while the agent is on a Dialog."""
        try:
            self.api.prompt_agent(pane, text)
        except HerdrError:
            return False
        return True

    def end(self, pane: str, seconds: float = END_SECONDS) -> None:
        """End the Claude Session in a pane, then close the pane; the Session itself stays on disk to resume."""
        self.api.send_keys(pane, "Escape")
        self.api.send_input(pane, "/exit", ("Enter",))
        deadline = time.time() + seconds
        while time.time() < deadline and any(p.id == pane and p.claude_session for p in self.panes()):
            time.sleep(1)
        self.api.close_pane(pane)

    def watch(self, on_change: Callable[[list[Pane]], None], stop: Callable[[], bool]) -> None:
        """Call on_change with every pane at start, on each change Herdr reports, and every RESYNC_SECONDS, until stop() is true."""
        while not stop():
            try:
                panes = self.panes()
                on_change(panes)
                subs = [Subscription(kind) for kind in CHANGES] + [Subscription(K.PANE_AGENT_STATUS_CHANGED, p.id) for p in panes]
                deadline = time.time() + RESYNC_SECONDS
                for _ in self.api.subscribe(subs, stop=lambda: stop() or time.time() > deadline):
                    break
            except (HerdrError, OSError, ValueError):
                time.sleep(3)
