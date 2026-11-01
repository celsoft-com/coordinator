import pytest

from coordinator import herdr, install, paths
from coordinator.bus import Bus
from coordinator.core import System


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    # No test touches the live bus, Herdr, launchctl, or the real home.
    monkeypatch.setattr(paths, "live_state", lambda: tmp_path / "live-never-used")
    monkeypatch.setattr(herdr.Herdr, "cli", lambda self, *a, **k: pytest.fail(f"a test ran herdr {' '.join(a)} for real"))
    monkeypatch.setattr(herdr.Herdr, "read", lambda self, pane: pytest.fail("a test read a real pane"))
    monkeypatch.setattr(install, "HOME", tmp_path / "home")
    monkeypatch.setattr(install, "RECORD", tmp_path / "install" / "record.json")
    monkeypatch.setattr(install, "launchctl", lambda *args: pytest.fail(f"a test ran launchctl {' '.join(args)} for real"))
    for name in ("HERDR_PANE_ID", "HERDR_WORKSPACE_ID", "COORD_BUS", "COORD_TOKEN"):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def system(tmp_path):
    return System(Bus(tmp_path / "state" / "bus.json"), tmp_path / "state", "http://127.0.0.1:1", launches=False)
