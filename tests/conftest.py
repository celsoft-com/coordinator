import pytest

from coordinator import install


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    # No test touches launchctl or the real home.
    monkeypatch.setattr(install, "HOME", tmp_path / "home")
    monkeypatch.setattr(install, "RECORD", tmp_path / "install" / "record.json")
    monkeypatch.setattr(install, "launchctl", lambda *args: pytest.fail(f"a test ran launchctl {' '.join(args)} for real"))
