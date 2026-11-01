import pytest

from coordinator import bus, cli, effort as effort_mod, herdr, heartbeat, install, limits, status, throttle


@pytest.fixture(autouse=True)
def private_maintenance(tmp_path, monkeypatch):
    # Maintenance Efforts are created on demand, so no test may write them into the checkout's tmp/.
    monkeypatch.setattr(effort_mod, "MAINTENANCE", tmp_path / "maintenance")
    monkeypatch.setattr(effort_mod, "OVERWATCH", tmp_path / "overwatch")
    monkeypatch.setattr(effort_mod, "HARNESS", tmp_path / "harness")
    monkeypatch.setattr(effort_mod, "ARCHITECT", tmp_path / "architect")
    monkeypatch.setattr(throttle, "STATE", tmp_path / "throttle")
    monkeypatch.setattr(throttle, "HISTORY", tmp_path / "throttle" / "history")
    monkeypatch.setattr(heartbeat, "_last", {})
    monkeypatch.setattr(heartbeat, "BEAT_EVERY", 0)
    monkeypatch.setattr(limits, "STATE", tmp_path / "throttle")
    # A start with no fresh Throttle level is refused at once rather than after waiting for a first sample.
    monkeypatch.setattr(limits, "FRESH_WAIT", 0)
    # Tests run from inside Coordinator, Planner, and Herdr Sessions, whose env would otherwise pick the Effort, pane, or LLM key.
    for name in ("COORD_AGENT_ID", "COORD_AGENT_TOKEN", "COORD_EFFORT", "COORD_PLAN", "COORD_ROLE", "COORD_WORKTREE_ADD", "HERDR_ENV", "HERDR_PANE_ID", "HERDR_TAB_ID",
                 "HERDR_WORKSPACE_ID", "OPENROUTER_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    # The install writes to ~/Library and drives launchctl, so tests get a temp home and fail on a real launchctl call.
    monkeypatch.setattr(install, "HOME", tmp_path / "home")
    monkeypatch.setattr(install, "RECORD", tmp_path / "install" / "record.json")
    monkeypatch.setattr(install, "launchctl", lambda *args: pytest.fail(f"a test ran launchctl {' '.join(args)} for real"))
    # The Hard Limit is live in throttle.toml, so a test that reaches a real exit fails instead of signalling a process.
    monkeypatch.setattr(limits, "exit_agent", lambda agent: pytest.fail(f"a test tried to exit {agent.get('name')} for real"))
    # Herdr runs Sean's live agents, so a test that reaches the real herdr CLI fails instead of touching them.
    monkeypatch.setattr(herdr, "run", lambda *args: pytest.fail(f"a test ran herdr {' '.join(args)} for real"))


@pytest.fixture(autouse=True, scope="session")
def no_live_bus(tmp_path_factory):
    # Every test's own bus is undone when it ends, and a thread a test left running would then reach the live bus
    # through these defaults (server.json names the live server); so for the whole run they point at a private one,
    # and a client of the live server's port fails the run.
    home = tmp_path_factory.mktemp("session-bus")
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr(bus, "DIR", home)
        mp.setattr(bus, "STATE", home / "state.json")
        mp.setattr(bus, "SERVER", home / "server.json")
        mp.setattr(bus, "_local", None)
        mp.setenv("COORD_BUS_DIR", str(home))
        real = bus.Remote.__init__

        def remote(self, port, *args, **kwargs):
            if port == bus.PORT:
                pytest.fail(f"a test reached the live bus server on port {port}")
            real(self, port, *args, **kwargs)

        mp.setattr(bus.Remote, "__init__", remote)
        yield home


@pytest.fixture(autouse=True)
def private_bus(tmp_path, monkeypatch):
    # Every test gets its own empty bus; nothing may reach the live one in the main checkout.
    monkeypatch.setattr(bus, "_bus", bus.Local(tmp_path / "bus" / "state.json", seed=False))
    monkeypatch.setattr(bus, "SERVER", tmp_path / "bus" / "server.json")
    monkeypatch.setattr(bus, "STATE", tmp_path / "bus" / "state.json")
    monkeypatch.setattr(bus, "DIR", tmp_path / "bus")
    # A test's own subprocesses inherit this, so they too reach only the test's bus, never the live one.
    monkeypatch.setenv("COORD_BUS_DIR", str(tmp_path / "bus"))


def register(*specs):
    """Put agents on the test's bus as if launched: (id, role, effort, lead) each, claimed by a Session s-<id>."""
    from coordinator import identity
    tokens = {}
    for agent_id, role, effort, lead, *pane in specs:
        tokens[agent_id] = identity.launch(agent_id, role, effort, lead, **({"pane": pane[0]} if pane else {}))["token"]
        identity.claim(agent_id, f"s-{agent_id}")
    return tokens


def inbox(agent_id):
    from coordinator import bus
    return [m["text"] for m in bus.get().call("inbox", auth=(None, None), id=agent_id, all=True)]


@pytest.fixture(autouse=True)
def web_server_up(monkeypatch):
    # The live web server holds port 8787 on Sean's Mac, so no test may read its state from the port; it is up unless a test says otherwise.
    from coordinator import web
    monkeypatch.setattr(web, "running", lambda: {"port": web.PORT})


@pytest.fixture(autouse=True)
def fresh_mirror(monkeypatch):
    # Tests change Herdr's fake state between reads, so the bus's mirror of it is always taken fresh.
    from coordinator import mirror
    monkeypatch.setattr(mirror, "MAX_AGE", -1)
