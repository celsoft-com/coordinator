"""A Sandbox runs beside the live bus from any worktree: its own state and ports, on the live bus's development folder."""

import urllib.request

import pytest

from conftest import dev_root
from coordinator import paths, sandbox
from coordinator.bus import Bus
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


def test_a_sandbox_works_in_the_live_bus_development_folder(served, live_dev):
    assert served.system.config.current().development_path == live_dev.resolve()
    assert served.system.catalogs.repo_list() == ["acme/api"]


def test_a_changed_development_folder_stays_changed_across_restarts(tmp_path, live_dev):
    other = tmp_path / "other"
    (other / "repos").mkdir(parents=True)
    for expected in (live_dev.resolve(), other):
        config = sandbox.config(tmp_path / "sandbox")
        config.track = config.launches = False
        s = Server(config)
        assert s.system.config.current().development_path == expected
        s.system.config.change({"development_root": str(other)})
        s.start()
        s.stop()


def test_a_sandbox_is_refused_on_a_folder_with_no_repos(tmp_path, live_dev):
    (tmp_path / "empty").mkdir()
    with pytest.raises(LiveRefused, match="no repos folder"):
        sandbox.config(tmp_path / "sandbox", tmp_path / "empty")


def test_the_sandboxs_page_says_it_is_the_sandbox(served):
    token = served.auth.redeem(served.auth.new_code())
    req = urllib.request.Request(f"http://127.0.0.1:{served.ports[1]}/", headers={"Cookie": f"coord_session_{served.ports[1]}={token}"})
    with urllib.request.urlopen(req, timeout=10) as r:
        html = r.read().decode()
    assert "<title>Coordinator sandbox</title>" in html and '<h1 data-test="title">Coordinator sandbox</h1>' in html


def test_the_instructions_name_the_link_the_pairing_code_and_how_to_restart_on_the_same_ports():
    text = sandbox.instructions("https://mac.ts.net:9001/", "ABCD1234", 9001, 9002)
    assert "https://mac.ts.net:9001/" in text and "ABCD1234" in text
    assert "mise run sandbox --web-port 9001 --bus-port 9002" in text and "SIGTERM" in text
