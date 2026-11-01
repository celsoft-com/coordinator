"""The one process: the bus, the bus API for Channels (127.0.0.1 only), the Web Page, and the Herdr tracker."""

import json
import shutil
import threading
from dataclasses import dataclass
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from coordinator import messages, view, web
from coordinator.auth import COOKIE, SESSION_DAYS, Auth
from coordinator.bus import SEAN, Bus
from coordinator.core import Refused, System
from coordinator.herdr import Herdr, here
from coordinator import paths

WEB_PORT = 8787
BUS_PORT = 8788
MAX_BODY = 65536
MAX_WAIT = 30


class LiveRefused(RuntimeError):
    pass


@dataclass
class Config:
    state: Path
    web_port: int = WEB_PORT
    bus_port: int = BUS_PORT
    herdr_session: str | None = None
    live: bool = False
    track: bool = True
    launches: bool = True
    types_folder: Path | None = None


def check_state(config: Config) -> None:
    """A server never takes the live state folder unless told it is the live one, so a sandbox cannot take it over."""
    if config.state.resolve() == paths.live_state().resolve() and not config.live:
        raise LiveRefused(f"{config.state} is the live bus; start with --live to serve it")
    if config.live and config.state.resolve() != paths.live_state().resolve():
        raise LiveRefused(f"--live serves only {paths.live_state()}")


def carry_pairing(config: Config) -> None:
    """Paired browsers stay paired across the move to v1: the old web folder's cookie store and secret are copied once."""
    old = paths.main_root() / "tmp" / "web"
    new = config.state / "web"
    if config.live and not new.exists() and old.exists():
        new.mkdir(parents=True)
        for name in ("sessions.json", "secret"):
            if (old / name).exists():
                shutil.copy2(old / name, new / name)


class Handler(BaseHTTPRequestHandler):
    system: System
    auth: Auth
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def reply(self, code: int, body, kind: str = "application/json", headers: dict | None = None) -> None:
        data = (json.dumps(body) if kind == "application/json" else body).encode()
        self.send_response(code)
        self.send_header("Content-Type", kind + ("; charset=utf-8" if "text" in kind or "json" in kind else ""))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def body(self) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise Refused("request too large")
        return self.rfile.read(n) if n else b""

    def json_body(self) -> dict:
        try:
            data = json.loads(self.body() or b"{}")
        except ValueError as e:
            raise Refused("body is not JSON") from e
        if not isinstance(data, dict):
            raise Refused("body must be an object")
        return data


class BusHandler(Handler):
    """The bus API, for Channels and the CLI on this Mac."""

    def caller(self) -> dict | None:
        auth = self.headers.get("Authorization", "")
        return self.system.bus.by_token(auth[7:]) if auth.startswith("Bearer ") else None

    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/api/next":
            me = self.caller()
            if not me:
                return self.reply(401, {"error": "unknown token"})
            wait = min(float(parse_qs(url.query).get("wait", ["0"])[0] or 0), MAX_WAIT)
            return self.reply(200, self.system.next_events(me["id"], wait))
        if url.path == "/api/state":
            return self.reply(200, self.system.bus.snapshot() | {"catalog_now": self.system.catalog()})
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            data = self.json_body()
            if path == "/api/wire":
                launch = self.system.wire_here(data.get("type") or "free", data.get("pane"), data.get("workspace"), data.get("cwd") or str(Path.home()))
                return self.reply(200, {"argv": launch.argv})
            me = self.caller()
            if not me:
                return self.reply(401, {"error": "unknown token"})
            if path == "/api/send":
                return self.reply(200, self.system.send(me["id"], data.get("type"), data.get("body") or {}))
            if path == "/api/ack":
                self.system.ack(me["id"], [int(i) for i in data.get("ids") or []], bool(data.get("catalog")))
                return self.reply(200, {"ok": True})
            self.reply(404, {"error": "not found"})
        except (Refused, messages.Invalid) as e:
            self.reply(400, {"error": str(e)})


class WebHandler(Handler):
    """The Web Page, behind tailscale serve; every request but pairing needs the paired cookie."""

    def token(self) -> str | None:
        cookie = SimpleCookie(self.headers.get("Cookie", ""))
        return cookie[COOKIE].value if COOKIE in cookie else None

    def paired(self) -> str | None:
        token = self.token()
        return token if self.auth.valid(token) else None

    def do_GET(self):
        path = urlparse(self.path).path.rstrip("/") or "/"
        if path == "/pair":
            return self.reply(200, web.pair_page(), "text/html")
        token = self.paired()
        if not token:
            if path == "/state.json":
                return self.reply(401, {"error": "not paired"})
            return self.reply(303, "", "text/plain", {"Location": "pair"})
        if path == "/":
            return self.reply(200, web.page(self.auth.csrf(token)), "text/html")
        if path == "/state.json":
            return self.reply(200, view.model(self.system.bus.snapshot(), [t.catalog() for t in self.system.types.values()]))
        self.reply(404, "not found", "text/plain")

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/pair":
            code = parse_qs(self.body().decode()).get("code", [""])[0]
            token = self.auth.redeem(code)
            if not token:
                return self.reply(403, web.pair_page("That code did not work."), "text/html")
            cookie = f"{COOKIE}={token}; Max-Age={SESSION_DAYS * 86400}; Path=/; HttpOnly; Secure; SameSite=Strict"
            return self.reply(303, "", "text/plain", {"Location": "./", "Set-Cookie": cookie})
        token = self.paired()
        if not token or self.headers.get("X-CSRF") != self.auth.csrf(token):
            return self.reply(403, {"error": "not paired"})
        if path != "/act":
            return self.reply(404, {"error": "not found"})
        try:
            data = self.json_body()
            self.reply(200, self.system.send(SEAN, data.get("type"), data.get("body") or {}))
        except (Refused, messages.Invalid) as e:
            self.reply(400, {"error": str(e)})


class Quiet(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        import sys
        if not isinstance(sys.exc_info()[1], OSError):
            super().handle_error(request, client_address)


class Server:
    def __init__(self, config: Config):
        check_state(config)
        carry_pairing(config)
        self.config = config
        self.stopping = threading.Event()
        bus = Bus(config.state / "bus.json")
        herdr = Herdr(config.herdr_session)
        self.system = System(bus, config.state, f"http://127.0.0.1:{config.bus_port}", herdr, config.types_folder,
                             workspace=here()[1], launches=config.launches)
        self.auth = Auth(config.state / "web")
        handlers = {name: type(name, (cls,), {"system": self.system, "auth": self.auth})
                    for name, cls in (("Bus", BusHandler), ("Web", WebHandler))}
        self.bus_http = Quiet(("127.0.0.1", config.bus_port), handlers["Bus"])
        self.web_http = Quiet(("127.0.0.1", config.web_port), handlers["Web"])
        self.system.bus_url = f"http://127.0.0.1:{self.ports[0]}"

    @property
    def ports(self) -> tuple[int, int]:
        return self.bus_http.server_address[1], self.web_http.server_address[1]

    def start(self) -> None:
        for s in (self.bus_http, self.web_http):
            threading.Thread(target=s.serve_forever, daemon=True).start()
        if self.config.track:
            threading.Thread(target=self.system.track, args=(self.stopping.is_set,), daemon=True).start()

    def stop(self) -> None:
        self.stopping.set()
        for s in (self.bus_http, self.web_http):
            s.shutdown()
            s.server_close()
