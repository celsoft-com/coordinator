import pytest

from coordinator import effort as effort_mod, heartbeat, status, throttle


@pytest.fixture(autouse=True)
def private_maintenance(tmp_path, monkeypatch):
    # Maintenance Efforts are created on demand, so no test may write them into the checkout's tmp/.
    monkeypatch.setattr(effort_mod, "MAINTENANCE", tmp_path / "maintenance")
    monkeypatch.setattr(effort_mod, "OVERWATCH", tmp_path / "overwatch")
    monkeypatch.setattr(throttle, "HISTORY", tmp_path / "throttle" / "history")
    monkeypatch.setattr(heartbeat, "HEARTBEATS", tmp_path / "heartbeats")
    monkeypatch.setattr(status, "STATUS", tmp_path / "status")
