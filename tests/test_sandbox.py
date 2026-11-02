"""A Sandbox runs beside the live bus from any worktree: its own state and ports, and a pinned development folder never the live one's."""

import urllib.request

import pytest

from conftest import dev_root
from coordinator import paths, sandbox, settings
from coordinator.bus import Bus
from coordinator.system.config import Config
from coordinator.web.server import LiveRefused, Server, ServerConfig


@pytest.fixture
def live_dev(tmp_path):
    """The live bus's development folder, as its stored settings name it."""
    root = dev_root(tmp_path)
    Bus(paths.live_state() / "bus.json").set_settings({"development_root": str(root)})
    return root


@pytest.fixture
def served(tmp_path, live_dev):
    config = sandbox.config(tmp_path / "sandbox")
    config.track = config.launches = False
    s = Server(config)
    s.start()
    yield s
    s.stop()


def test_the_live_bus_is_refused_from_a_worktree(monkeypatch):
    monkeypatch.setattr(paths, "is_main_checkout", lambda: False)
    with pytest.raises(LiveRefused, match="mise run sandbox"):
        Server(ServerConfig(paths.live_state(), 0, 0, live=True, track=False))


def test_a_sandbox_defaults_to_this_checkouts_tmp_sandbox_and_free_ports(tmp_path, live_dev, monkeypatch):
    assert paths.sandbox_state() == paths.ROOT / "tmp" / "sandbox"
    monkeypatch.setattr(paths, "sandbox_state", lambda: tmp_path / "sb")
    config = sandbox.config()
    assert config.state == (tmp_path / "sb").resolve()
    assert (config.web_port, config.bus_port, config.live) == (0, 0, False)


def test_a_sandbox_works_in_a_scratch_development_folder_with_one_demo_repo(tmp_path, served):
    development = tmp_path / "sandbox" / "dev"
    assert served.system.config.current().development_path == development
    assert served.system.catalogs.repo_list() == [sandbox.DEMO]
    assert served.system.catalogs.repos.has_commits(development, sandbox.DEMO)
    assert sandbox.scratch_development(tmp_path / "sandbox") == development


def test_a_sandboxs_development_folder_is_pinned(served):
    with pytest.raises(settings.Invalid, match="Development folder: fixed for this Sandbox"):
        served.system.config.change({"development_root": "~/Development"})
    assert served.system.config.change({"wake_retry_seconds": 30}).wake_retry_seconds == 30
    assert "development_root" not in served.system.bus.stored_settings()


def test_a_sandbox_is_refused_on_the_live_development_folder_or_one_with_no_repos(tmp_path, live_dev):
    with pytest.raises(LiveRefused, match="live bus's development folder"):
        sandbox.config(tmp_path / "sandbox", live_dev)
    (tmp_path / "empty").mkdir()
    with pytest.raises(LiveRefused, match="no repos folder"):
        sandbox.config(tmp_path / "sandbox", tmp_path / "empty")


def test_pinned_settings_win_over_stored_ones(tmp_path):
    bus = Bus(None)
    bus.set_settings({"development_root": str(dev_root(tmp_path))})
    other = tmp_path / "other"
    (other / "repos").mkdir(parents=True)
    assert Config(bus, {"development_root": str(other)}).current().development_path == other


def test_the_sandboxs_page_says_it_is_the_sandbox(served):
    token = served.auth.redeem(served.auth.new_code())
    req = urllib.request.Request(f"http://127.0.0.1:{served.ports[1]}/", headers={"Cookie": f"coord_session={token}"})
    with urllib.request.urlopen(req, timeout=10) as r:
        html = r.read().decode()
    assert "<title>Coordinator sandbox</title>" in html and '<h1 data-test="title">Coordinator sandbox</h1>' in html
