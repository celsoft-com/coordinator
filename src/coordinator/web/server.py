"""The one process: the bus, its API for Ports on 127.0.0.1, the Web Page, and the loops that track Herdr and wake Sessions."""

import shutil
import sys
import threading
from dataclasses import dataclass
from http.server import ThreadingHTTPServer
from pathlib import Path

from coordinator import log, paths
from coordinator.bus import Bus
from coordinator.herdr import Herdr, HerdrApi, Transport
from coordinator.system import System
from coordinator.web.auth import COOKIE, Auth
from coordinator.web.handlers import BusApi, WebPage

WEB_PORT = 8787
BUS_PORT = 8788


class LiveRefused(RuntimeError):
    pass


@dataclass
class ServerConfig:
    state: Path
    web_port: int = WEB_PORT
    bus_port: int = BUS_PORT
    herdr_socket: Path | None = None
    live: bool = False
    track: bool = True
    launches: bool = True
    types_folder: Path | None = None
    development_root: Path | None = None
    title: str = "Coordinator"


def check_state(config: ServerConfig) -> None:
    """A server never takes the live state folder unless told it is the live one, so a sandbox cannot take it over."""
    if config.state.resolve() == paths.live_state().resolve() and not config.live:
        raise LiveRefused(f"{config.state} is the live bus; start with --live to serve it")
    if config.live and config.state.resolve() != paths.live_state().resolve():
        raise LiveRefused(f"--live serves only {paths.live_state()}")
    if config.live and not paths.is_main_checkout():
        raise LiveRefused(f"{paths.ROOT} is a worktree; the live bus runs only from the main checkout, {paths.main_root()}. "
                          "Run mise run sandbox here instead")


def carry_pairing(config: ServerConfig) -> None:
    """Paired browsers stay paired across the move to v1: the old web folder's cookie store and secret are copied once."""
    old, new = paths.main_root() / "tmp" / "web", config.state / "web"
    if config.live and not new.exists() and old.exists():
        new.mkdir(parents=True)
        for name in ("sessions.json", "secret"):
            if (old / name).exists():
                shutil.copy2(old / name, new / name)


LOG = log.get("server")


class Quiet(ThreadingHTTPServer):
    """A browser or Port hanging up mid-request is normal; any other error a request raises is logged with its traceback."""
    daemon_threads = True

    def handle_error(self, request, client_address):
        if not isinstance(sys.exc_info()[1], OSError):
            LOG.exception("a request from %s failed", client_address[0] if client_address else "?")


class Server:
    def __init__(self, config: ServerConfig):
        check_state(config)
        carry_pairing(config)
        log.to_file(config.state)
        self.config = config
        self.stopping = threading.Event()
        self.auth = Auth(config.state / "web")
        bus_api = type("Bus", (BusApi,), {"auth": self.auth})
        web_page = type("Web", (WebPage,), {"auth": self.auth, "title": config.title})
        self.bus_http = Quiet(("127.0.0.1", config.bus_port), bus_api)
        self.web_http = Quiet(("127.0.0.1", config.web_port), web_page)
        # Browsers keep cookies by host, not port, so each server's cookie is named by its port to keep pairings apart.
        web_page.cookie = f"{COOKIE}_{self.ports[1]}"
        herdr = Herdr(HerdrApi(Transport(config.herdr_socket)))
        self.system = System(Bus(config.state / "bus.json"), config.state, f"http://127.0.0.1:{self.ports[0]}", herdr,
                             config.types_folder, launches=config.launches)
        if config.development_root and "development_root" not in self.system.bus.stored_settings():
            self.system.config.change({"development_root": str(config.development_root)})
        bus_api.system = web_page.system = self.system

    @property
    def ports(self) -> tuple[int, int]:
        return self.bus_http.server_address[1], self.web_http.server_address[1]

    def start(self) -> None:
        loops = [s.serve_forever for s in (self.bus_http, self.web_http)]
        if self.config.track:
            loops += [lambda: self.system.tracker.run(self.stopping.is_set), lambda: self.system.waker.run(self.stopping.is_set)]
        for loop in loops:
            threading.Thread(target=loop, daemon=True).start()

    def stop(self) -> None:
        self.stopping.set()
        for s in (self.bus_http, self.web_http):
            s.shutdown()
            s.server_close()
