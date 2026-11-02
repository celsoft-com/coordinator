"""A Sandbox: a server of this checkout's own code on a bus of its own, safe to run beside the live one from any worktree.

Its state is this checkout's tmp/sandbox, its ports are any free ones, and its development folder is pinned, by default to a
scratch one inside its state with one demo repo, so its agents, worktrees, and cleanup never touch Sean's real repos and its
tracker never records his Sessions."""

import subprocess
from pathlib import Path

from coordinator import paths
from coordinator.bus import Bus
from coordinator.system.config import Config
from coordinator.web.server import LiveRefused, ServerConfig

DEMO = "sandbox/demo"


def live_development() -> Path:
    """The live bus's development folder, read from its state and never written."""
    return Config(Bus(paths.live_state() / "bus.json")).current().development_path


def scratch_development(state: Path) -> Path:
    """A development folder inside the Sandbox's state, with one repo of one commit for its agents to start in."""
    root = state / "dev"
    repo = root / "repos" / DEMO
    if not (repo / ".git").exists():
        repo.mkdir(parents=True, exist_ok=True)
        git = ["git", "-C", str(repo), "-c", "user.name=Sandbox", "-c", "user.email=sandbox@localhost"]
        subprocess.run(["git", "init", "-q", "-b", "main", str(repo)], check=True)
        (repo / "README.md").write_text("A scratch repo for agents a Sandbox starts.\n")
        subprocess.run([*git, "add", "README.md"], check=True)
        subprocess.run([*git, "commit", "-q", "-m", "chore: scratch repo"], check=True)
    return root


def config(state: Path | None = None, development: Path | None = None, web_port: int = 0, bus_port: int = 0,
           herdr_socket: Path | None = None) -> ServerConfig:
    """The Sandbox's server: refused on the live bus's development folder, where its agents would make worktrees the live bus
    does not know and its cleanup could remove real ones."""
    state = (state or paths.sandbox_state()).resolve()
    development = development.expanduser().resolve() if development else scratch_development(state)
    if not (development / "repos").is_dir():
        raise LiveRefused(f"no repos folder in {development}")
    if development == live_development().resolve():
        raise LiveRefused(f"{development} is the live bus's development folder; a Sandbox works in a folder of its own")
    return ServerConfig(state, web_port, bus_port, herdr_socket, development_root=development, title="Coordinator sandbox")
