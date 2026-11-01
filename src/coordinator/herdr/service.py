"""What the system asks of Herdr, in its own terms: what is in each pane, launching a command in a new tab, waking or
ending the agent in a pane, and watching for changes. Built only on the typed API."""

import shlex
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from coordinator import log
from coordinator.herdr.api import HerdrApi, Subscription
from coordinator.herdr.pane import Pane
from coordinator.herdr.transport import HerdrError
from coordinator.herdr.types import EventKind as K

LOG = log.get("herdr")
END_SECONDS = 20
START_SECONDS = 60
RESYNC_SECONDS = 10
CHANGES = (K.PANE_CREATED, K.PANE_CLOSED, K.PANE_UPDATED, K.PANE_EXITED, K.PANE_AGENT_DETECTED, K.TAB_CREATED, K.TAB_CLOSED)


class WorktreeBusy(HerdrError):
    """A Claude Session is already running in the worktree for that branch, from this server or another."""

    def __init__(self, branch: str, path: str, sessions: list[str]):
        super().__init__(f"a Claude Session is already working on branch {branch} in {path}: {', '.join(sessions)}")
        self.branch, self.path, self.sessions = branch, path, sessions


@dataclass(frozen=True)
class Place:
    """Where a lane's agent runs: its worktree's workspace and folder, and the default tab of a workspace just made."""
    workspace: str
    path: str
    new_tab: str | None = None


class Herdr:
    def __init__(self, api: HerdrApi | None = None):
        self.api = api or HerdrApi()

    def panes(self) -> list[Pane]:
        return self.api.panes()

    def place(self, checkout: str, repo: str, branch: str, path: str, ours: frozenset[str] = frozenset()) -> Place:
        """The workspace of the repo's worktree for branch: an existing one (which must have no Claude Session but ours in it),
        or one Herdr makes, from the repo's own workspace so Herdr groups them, from the branch if it exists or as new."""
        repo_workspace = self.repo_workspace(checkout, repo)
        existing = self.api.worktrees(workspace=repo_workspace).branch(branch)
        if not existing:
            made = self.api.create_worktree(repo_workspace, branch, path, branch)
            return Place(made.workspace, path, made.tab)
        busy = [s for s in self.sessions_in(existing.path) if s not in ours]
        if busy:
            raise WorktreeBusy(branch, existing.path, busy)
        return Place(existing.workspace or self.api.open_worktree(repo_workspace, existing.path, branch), existing.path)

    def launch_in_worktree(self, checkout: str, repo: str, branch: str, path: str, argv: list[str], ours: frozenset[str] = frozenset()) -> str:
        """Run the command in a tab of its own in the repo's worktree for branch (see place). Returns its pane."""
        where = self.place(checkout, repo, branch, path, ours)
        # A tab of its own: Sean's Herdr layout may replace the panes a new workspace opens with.
        pane = self.api.create_tab(where.workspace, where.path, branch)
        self.run(pane, where.path, argv)
        if where.new_tab:
            self.close_if_bare(where.new_tab)
        return pane

    def relaunch_in_worktree(self, checkout: str, repo: str, branch: str, path: str, argv: list[str], ours: frozenset[str] = frozenset()) -> str:
        """Run the command in the worktree for branch again: in an empty pane there if one is waiting, else in a new tab."""
        where = self.place(checkout, repo, branch, path, ours)
        pane = None if where.new_tab else self.bare_pane(where.workspace)
        if not pane:
            pane = self.api.create_tab(where.workspace, where.path, branch)
            if where.new_tab:
                self.close_if_bare(where.new_tab)
        self.run(pane, where.path, argv)
        return pane

    def bare_pane(self, workspace: str) -> str | None:
        """A pane in the workspace running nothing but its shell, ready to run a command."""
        return next((p.id for p in self.panes() if p.workspace == workspace and not p.claude_session and self.api.is_bare_shell(p.id)), None)

    def wait_for(self, pane: str, claude_session: str, seconds: float = START_SECONDS) -> bool:
        """Whether the Claude Session shows in the pane within seconds; False once the pane is gone or the time is up."""
        deadline = time.time() + seconds
        while time.time() < deadline:
            panes = {p.id: p for p in self.panes()}
            if pane not in panes:
                return False
            if panes[pane].claude_session == claude_session:
                return True
            time.sleep(1)
        return False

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

    def end(self, pane: str, seconds: float = END_SECONDS, close: bool = True) -> None:
        """End the Claude Session in a pane, then close the pane unless told not to; the Session stays on disk to resume."""
        if any(p.id == pane and p.claude_session for p in self.panes()):
            self.api.send_keys(pane, "Escape")
            self.api.send_input(pane, "/exit", ("Enter",))
            deadline = time.time() + seconds
            while time.time() < deadline and any(p.id == pane and p.claude_session for p in self.panes()):
                time.sleep(1)
        if close:
            self.close(pane)

    def close(self, pane: str) -> None:
        """Close a pane, unless it is already gone."""
        if any(p.id == pane for p in self.panes()):
            self.api.close_pane(pane)

    def remove_worktree(self, checkout: str, repo: str, branch: str, force: bool = False, ours: frozenset[str] = frozenset()) -> bool:
        """Remove the repo's worktree for branch through Herdr, its folder included; False when it has none. Refused while a
        Claude Session not in ours runs in it."""
        repo_workspace = self.repo_workspace(checkout, repo)
        existing = self.api.worktrees(workspace=repo_workspace).branch(branch)
        if not existing:
            return False
        busy = [s for s in self.sessions_in(existing.path) if s not in ours]
        if busy:
            raise WorktreeBusy(branch, existing.path, busy)
        self.api.remove_worktree(existing.workspace or self.api.open_worktree(repo_workspace, existing.path, branch), force)
        return True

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
