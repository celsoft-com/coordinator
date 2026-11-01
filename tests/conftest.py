import subprocess

import pytest

from coordinator import install, paths
from coordinator.bus import Bus
from coordinator.herdr import Pane, integration, transport
from coordinator.model import Session, SessionKind
from coordinator.system import System


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    # No test touches the live bus, Herdr, launchctl, or the real home.
    monkeypatch.setattr(paths, "live_state", lambda: tmp_path / "live-never-used")
    # Herdr's default socket points nowhere, so only a test's own fake Herdr is ever reached.
    monkeypatch.setattr(transport, "SOCKET", tmp_path / "no-herdr.sock")
    monkeypatch.setattr(integration, "CLAUDE_SETTINGS", tmp_path / "no-claude-settings.json")
    monkeypatch.setattr(install, "HOME", tmp_path / "home")
    monkeypatch.setattr(install, "RECORD", tmp_path / "install" / "record.json")
    monkeypatch.setattr(install, "launchctl", lambda *args: pytest.fail(f"a test ran launchctl {' '.join(args)} for real"))
    for name in ("HERDR_PANE_ID", "HERDR_WORKSPACE_ID", "COORD_BUS", "COORD_TOKEN"):
        monkeypatch.delenv(name, raising=False)


def dev_root(tmp_path):
    """A development folder like Sean's: one clone, one plain folder, and one linked worktree (its .git is a file)."""
    root = tmp_path / "Development"
    clone(root / "repos" / "acme" / "api")
    (root / "repos" / "acme" / "notes").mkdir(parents=True, exist_ok=True)
    (root / "repos" / "acme" / "wt").mkdir(parents=True, exist_ok=True)
    (root / "repos" / "acme" / "wt" / ".git").write_text("gitdir: elsewhere\n")
    return root


def clone(path, commit=True):
    """A real git repository, with one commit unless asked for none."""
    if not (path / ".git").exists():
        path.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "init", "-q", "-b", "main", str(path)], check=True)
        if commit:
            subprocess.run(["git", "-C", str(path), "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init"], check=True)
    return path


class FakeHerdr:
    """The Herdr services, recorded instead of run: what the system asked of Herdr, and panes a test sets."""

    def __init__(self, panes=(), blocked=()):
        self.panes_now, self.blocked = list(panes), set(blocked)
        self.launched, self.relaunched, self.woken, self.ended, self.fails = [], [], [], [], set()
        self.closed, self.removed = [], []

    def panes(self) -> list[Pane]:
        return self.panes_now

    def launch_in_worktree(self, checkout, repo, branch, path, argv, ours=frozenset()):
        self.launched.append((checkout, repo, branch, path, argv))
        return f"w1:p{len(self.launched) + 10}"

    def wake(self, pane, text):
        if pane in self.blocked:
            return False
        self.woken.append((pane, text))
        return True

    def relaunch_in_worktree(self, checkout, repo, branch, path, argv, ours=frozenset()):
        self.relaunched.append((branch, path, argv))
        return f"w1:p{len(self.relaunched) + 50}"

    def wait_for(self, pane, claude_session, seconds=0):
        """Whether a launched Claude comes up: a test lists the ids that fail to."""
        return claude_session not in self.fails

    def running(self, claude_session):
        return next((p for p in self.panes_now if p.claude_session == claude_session), None)

    def end(self, pane, seconds=0, close=True):
        self.ended.append(pane)
        if close:
            self.closed.append(pane)

    def close(self, pane):
        self.closed.append(pane)

    def remove_worktree(self, checkout, repo, branch, force=False, ours=frozenset()):
        self.removed.append((repo, branch, force))
        return True

    def watch(self, on_change, stop):
        on_change(self.panes_now)


@pytest.fixture
def herdr():
    return FakeHerdr()


@pytest.fixture
def system(tmp_path, herdr):
    s = System(Bus(tmp_path / "state" / "bus.json"), tmp_path / "state", "http://127.0.0.1:1", herdr=herdr, launches=False)
    s.config.change({"development_root": str(dev_root(tmp_path))})
    return s


def add(system, sid, kind=SessionKind.AGENT, **fields) -> Session:
    return system.bus.add_session(Session(id=sid, kind=kind, **fields))
