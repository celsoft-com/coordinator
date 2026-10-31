import pytest

from coordinator import cli, effort as effort_mod, heartbeat, install, limits, status, throttle


@pytest.fixture(autouse=True)
def private_maintenance(tmp_path, monkeypatch):
    # Maintenance Efforts are created on demand, so no test may write them into the checkout's tmp/.
    monkeypatch.setattr(effort_mod, "MAINTENANCE", tmp_path / "maintenance")
    monkeypatch.setattr(effort_mod, "OVERWATCH", tmp_path / "overwatch")
    monkeypatch.setattr(effort_mod, "HARNESS", tmp_path / "harness")
    # From a linked worktree, coord doing also searches the main checkout's tmp/, so no test may reach the real one.
    monkeypatch.setattr(cli, "main_tmp", lambda: None)
    monkeypatch.setattr(throttle, "HISTORY", tmp_path / "throttle" / "history")
    monkeypatch.setattr(heartbeat, "HEARTBEATS", tmp_path / "heartbeats")
    monkeypatch.setattr(status, "STATUS", tmp_path / "status")
    monkeypatch.setattr(limits, "STATE", tmp_path / "throttle")
    # Tests run from inside Coordinator, Planner, and Herdr Sessions, whose env would otherwise pick the Effort, pane, or LLM key.
    for name in ("COORD_EFFORT", "COORD_PLAN", "COORD_ROLE", "COORD_WORKTREE_ADD", "HERDR_ENV", "HERDR_PANE_ID", "HERDR_TAB_ID",
                 "HERDR_WORKSPACE_ID", "OPENROUTER_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    # The install writes to ~/Library and drives launchctl, so tests get a temp home and fail on a real launchctl call.
    monkeypatch.setattr(install, "HOME", tmp_path / "home")
    monkeypatch.setattr(install, "RECORD", tmp_path / "install" / "record.json")
    monkeypatch.setattr(install, "launchctl", lambda *args: pytest.fail(f"a test ran launchctl {' '.join(args)} for real"))
    # The Hard Limit is live in throttle.toml, so a test that reaches a real exit fails instead of signalling a process.
    monkeypatch.setattr(limits, "exit_agent", lambda agent: pytest.fail(f"a test tried to exit {agent.get('name')} for real"))
