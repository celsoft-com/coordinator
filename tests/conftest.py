import pytest

from coordinator import effort as effort_mod, heartbeat, limits, status, throttle


@pytest.fixture(autouse=True)
def private_maintenance(tmp_path, monkeypatch):
    # Maintenance Efforts are created on demand, so no test may write them into the checkout's tmp/.
    monkeypatch.setattr(effort_mod, "MAINTENANCE", tmp_path / "maintenance")
    monkeypatch.setattr(effort_mod, "OVERWATCH", tmp_path / "overwatch")
    monkeypatch.setattr(throttle, "HISTORY", tmp_path / "throttle" / "history")
    monkeypatch.setattr(heartbeat, "HEARTBEATS", tmp_path / "heartbeats")
    monkeypatch.setattr(status, "STATUS", tmp_path / "status")
    monkeypatch.setattr(limits, "STATE", tmp_path / "throttle")
    # The Hard Limit is live in throttle.toml, so a test that reaches a real exit fails instead of signalling a process.
    monkeypatch.setattr(limits, "exit_agent", lambda agent: pytest.fail(f"a test tried to exit {agent.get('name')} for real"))
