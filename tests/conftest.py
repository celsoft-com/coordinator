import pytest

from coordinator import herdr, install, paths
from coordinator.bus import Bus
from coordinator.core import System


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    # No test touches the live bus, Herdr, launchctl, or the real home.
    monkeypatch.setattr(paths, "live_state", lambda: tmp_path / "live-never-used")
    monkeypatch.setattr(herdr.Herdr, "_connect", lambda self: pytest.fail("a test reached the real Herdr socket"))
    monkeypatch.setattr(install, "HOME", tmp_path / "home")
    monkeypatch.setattr(install, "RECORD", tmp_path / "install" / "record.json")
    monkeypatch.setattr(install, "launchctl", lambda *args: pytest.fail(f"a test ran launchctl {' '.join(args)} for real"))
    for name in ("HERDR_PANE_ID", "HERDR_WORKSPACE_ID", "COORD_BUS", "COORD_TOKEN"):
        monkeypatch.delenv(name, raising=False)


def dev_root(tmp_path):
    """A development folder like Sean's: one clone, one plain folder, and one linked worktree (its .git is a file)."""
    root = tmp_path / "Development"
    (root / "repos" / "acme" / "api" / ".git").mkdir(parents=True)
    (root / "repos" / "acme" / "notes").mkdir(parents=True)
    (root / "repos" / "acme" / "wt").mkdir(parents=True)
    (root / "repos" / "acme" / "wt" / ".git").write_text("gitdir: elsewhere\n")
    return root


@pytest.fixture
def system(tmp_path):
    s = System(Bus(tmp_path / "state" / "bus.json"), tmp_path / "state", "http://127.0.0.1:1", launches=False)
    s.change_settings({"development_root": str(dev_root(tmp_path))})
    return s
