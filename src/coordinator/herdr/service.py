"""What the system asks of Herdr, in its own terms: what is in each pane, launching a command in a new tab, waking or
ending the agent in a pane, and watching for changes. Built only on the typed API."""

import shlex
import time
from collections.abc import Callable
from pathlib import Path

from coordinator import log
from coordinator.herdr.api import HerdrApi, Subscription
from coordinator.herdr.pane import Pane
from coordinator.herdr.transport import HerdrError
from coordinator.herdr.types import EventKind as K

LOG = log.get("herdr")
END_SECONDS = 20
RESYNC_SECONDS = 10
CHANGES = (K.PANE_CREATED, K.PANE_CLOSED, K.PANE_UPDATED, K.PANE_EXITED, K.PANE_AGENT_DETECTED, K.TAB_CREATED, K.TAB_CLOSED)


class WorktreeBusy(HerdrError):
    """A Claude Session is already running in the worktree for that branch, from this server or another."""

    def __init__(self, branch: str, path: str, sessions: list[str]):
        super().__init__(f"a Claude Session is already working on branch {branch} in {path}: {', '.join(sessions)}")
        self.branch, self.path, self.sessions = branch, path, sessions


class Herdr:
    def __init__(self, api: HerdrApi | None = None):
        self.api = api or HerdrApi()

    def panes(self) -> list[Pane]:
        return self.api.panes()

    def launch_in_worktree(self, checkout: str, repo: str, branch: str, path: str, argv: list[str], ours: frozenset[str] = frozenset()) -> str:
        """Run the command in the repo's worktree for branch, made by Herdr from the repo's own workspace so Herdr groups them.
        A worktree the branch already has is reused unless a Claude Session not in ours is running in it. Returns the pane."""
        repo_workspace = self.repo_workspace(checkout, repo)
        existing = self.api.worktrees(workspace=repo_workspace).branch(branch)
        if existing:
            path = existing.path
            busy = [s for s in self.sessions_in(path) if s not in ours]
            if busy:
                raise WorktreeBusy(branch, path, busy)
            workspace = existing.workspace or self.api.open_worktree(repo_workspace, path, branch)
            default_tab = None
        else:
            made = self.api.create_worktree(repo_workspace, branch, path, branch)
            workspace, default_tab = made.workspace, made.tab
        # A tab of its own: Sean's Herdr layout may replace the panes a new workspace opens with.
        pane = self.api.create_tab(workspace, path, branch)
        self.run(pane, path, argv)
        if default_tab:
            self.close_if_bare(default_tab)
        return pane

    def close_if_bare(self, tab: str) -> bool:
        """Close a tab we caused to open, only while it is one pane running nothing but its shell; a layout that split it,
        or anything running in it, Claude included, keeps it."""
        panes = [p for p in self.panes() if p.tab == tab]
        if len(panes) != 1 or panes[0].claude_session or not self.api.is_bare_shell(panes[0].id):
            return False
        self.api.close_tab(tab)
        return True

    def running(self, claude_session: str) -> Pane | None:
        """The pane a Claude Session is running in, if it is running anywhere in Herdr."""
        return next((p for p in self.panes() if p.claude_session == claude_session), None)

    def sessions_in(self, folder: str) -> list[str]:
        """The Claude Sessions running in any pane inside folder."""
        root = Path(folder).resolve()
        return [p.claude_session for p in self.panes()
                if p.claude_session and p.cwd and (Path(p.cwd).resolve() == root or root in Path(p.cwd).resolve().parents)]

    def repo_workspace(self, checkout: str, repo: str) -> str:
        """The workspace open on the repo's main checkout, its default branch, made when there is none. No agent runs in it."""
        return self.api.worktrees(cwd=checkout).workspace or self.api.create_workspace(checkout, repo)

    def run(self, pane: str, cwd: str, argv: list[str]) -> None:
        self.api.send_input(pane, f"cd {shlex.quote(cwd)} && {shlex.join(argv)}", ("Enter",))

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
            except (HerdrError, OSError, ValueError) as e:
                LOG.warning("watching Herdr: %s; trying again", e)
                time.sleep(3)
