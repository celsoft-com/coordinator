"""A Sandbox: a server of this checkout's own code on a bus of its own, safe to run beside the live one from any worktree.

Its state is this checkout's tmp/sandbox and its ports are any free ones. It starts on the live bus's development folder, so its
agents work in the real repos; a worktree with a Claude Session already running in it is never reused, so it never takes one over."""

from pathlib import Path

from coordinator import paths
from coordinator.bus import Bus
from coordinator.system.config import Config
from coordinator.web.server import LiveRefused, ServerConfig


def live_development() -> Path:
    """The live bus's development folder, read from its state and never written."""
    return Config(Bus(paths.live_state() / "bus.json")).current().development_path


def config(state: Path | None = None, development: Path | None = None, web_port: int = 0, bus_port: int = 0,
           herdr_socket: Path | None = None) -> ServerConfig:
    state = (state or paths.sandbox_state()).resolve()
    development = development.expanduser().resolve() if development else live_development()
    if not (development / "repos").is_dir():
        raise LiveRefused(f"no repos folder in {development}")
    return ServerConfig(state, web_port, bus_port, herdr_socket, development_root=development, title="Coordinator sandbox")
