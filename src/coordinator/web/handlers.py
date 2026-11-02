"""HTTP handling: the bus API the Ports call on 127.0.0.1, and the Web Page behind tailscale serve."""

import json
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from coordinator import log, messages, settings
from coordinator.model import SEAN, Session
from coordinator.system import Refused, System
from coordinator.web import page, view
from coordinator.web.auth import COOKIE, SESSION_DAYS, Auth

MAX_BODY = 65536
LOG = log.get("http")
REFUSALS = (Refused, messages.Invalid, settings.Invalid)


class BadRequest(ValueError):
    pass


class Handler(BaseHTTPRequestHandler):
    system: System
    auth: Auth
    title = "Coordinator"
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def reply(self, code: int, body, kind: str = "application/json", headers: dict | None = None) -> None:
        data = (json.dumps(body) if kind == "application/json" else body).encode()
        self.send_response(code)
        self.send_header("Content-Type", f"{kind}; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def raw_body(self) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        if n > MAX_BODY:
            raise BadRequest("request too large")
        return self.rfile.read(n) if n else b""

    def json_body(self) -> dict:
        try:
            data = json.loads(self.raw_body() or b"{}")
        except ValueError as e:
            raise BadRequest("body is not JSON") from e
        if not isinstance(data, dict):
            raise BadRequest("body must be an object")
        return data

    def answer(self, act) -> None:
        """Reply with what act returns, or 400 with why it was refused."""
        try:
            self.reply(200, act())
        except (*REFUSALS, BadRequest) as e:
            LOG.warning("refused %s %s: %s", self.command, self.path, e)
            self.reply(400, {"error": str(e)})


class BusApi(Handler):
    """For Ports and the CLI on this Mac; every Session's call carries its token."""

    def caller(self) -> Session | None:
        auth = self.headers.get("Authorization", "")
        return self.system.bus.by_token(auth[7:]) if auth.startswith("Bearer ") else None

    def do_GET(self):
        if urlparse(self.path).path == "/api/state":
            return self.reply(200, self.system.bus.snapshot().model_dump(mode="json", by_alias=True))
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/sean":
            # Sean's own commands on this Mac (mise run claude), which act as sean, as the Web Page does.
            return self.answer(lambda: self._send(SEAN, self.json_body()))
        if path != "/api/send":
            return self.reply(404, {"error": "not found"})
        me = self.caller()
        if not me:
            return self.reply(401, {"error": "unknown token"})
        if not me.address:
            return self.reply(403, {"error": "this Session has no lane address, so it cannot use the bus"})
        self.answer(lambda: self._send(me.address, self.json_body()))

    def _send(self, sender: str, data: dict) -> dict:
        return self.system.messaging.send(sender, data.get("type"), data.get("body") or {})


class WebPage(Handler):
    """Sean's page; every request but pairing needs the paired cookie, and every post its CSRF token."""
    cookie = COOKIE

    def token(self) -> str | None:
        cookie = SimpleCookie(self.headers.get("Cookie", ""))
        return cookie[self.cookie].value if self.cookie in cookie else None

    def paired(self) -> str | None:
        token = self.token()
        return token if self.auth.valid(token) else None

    def do_GET(self):
        path = urlparse(self.path).path.rstrip("/") or "/"
        if path == "/pair":
            return self.reply(200, page.pair_page(), "text/html")
        token = self.paired()
        if not token:
            if path == "/state.json":
                return self.reply(401, {"error": "not paired"})
            return self.reply(303, "", "text/plain", {"Location": "pair"})
        if path == "/":
            return self.reply(200, page.page(self.auth.csrf(token), self.title), "text/html")
        if path == "/state.json":
            return self.reply(200, view.model(self.system))
        if path == "/cleanup.json":
            return self.answer(lambda: self.system.cleanup.preview(parse_qs(urlparse(self.path).query).get("s", [""])[0]).model_dump())
        self.reply(404, "not found", "text/plain")

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/pair":
            return self._pair(parse_qs(self.raw_body().decode()).get("code", [""])[0])
        token = self.paired()
        if not token or self.headers.get("X-CSRF") != self.auth.csrf(token):
            return self.reply(403, {"error": "not paired"})
        if path == "/act":
            return self.answer(lambda: self._act(self.json_body()))
        if path == "/cleanup":
            return self.answer(lambda: self._cleanup(self.json_body()))
        if path == "/settings":
            return self.answer(lambda: {"settings": settings.describe(self.system.config.change(self.json_body()))})
        self.reply(404, {"error": "not found"})

    def _cleanup(self, data: dict) -> dict:
        steps = data.get("steps")
        if not isinstance(steps, list):
            raise BadRequest("steps must be a list")
        return self.system.cleanup.run(str(data.get("session", "")), steps)

    def _act(self, data: dict) -> dict:
        return self.system.messaging.send(SEAN, data.get("type"), data.get("body") or {})

    def _pair(self, code: str) -> None:
        token = self.auth.redeem(code)
        if not token:
            return self.reply(403, page.pair_page("That code did not work."), "text/html")
        cookie = f"{self.cookie}={token}; Max-Age={SESSION_DAYS * 86400}; Path=/; HttpOnly; Secure; SameSite=Strict"
        self.reply(303, "", "text/plain", {"Location": "./", "Set-Cookie": cookie})
