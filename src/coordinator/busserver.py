"""The bus's own listener, on 127.0.0.1 only and never behind tailscale serve: every other process reaches the bus here."""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from coordinator import bus

MAX_BODY = 1 << 20


class BusHandler(BaseHTTPRequestHandler):
    server_version = "coord-bus"
    sys_version = ""

    def log_message(self, *args) -> None:
        pass

    def reply(self, code: int, data: dict) -> None:
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def body(self) -> dict | None:
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            return None
        try:
            return json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            return None

    def do_POST(self) -> None:
        # A browser page could reach 127.0.0.1, so only requests naming this exact host are served (no DNS rebinding).
        if self.headers.get("Host") not in self.server.hosts:
            return self.reply(400, {"error": "bad host"})
        data = self.body()
        if data is None:
            return self.reply(400, {"error": "the request body must be JSON under 1 MB"})
        if self.path == "/bus":
            return self.handle_op(data)
        self.reply(404, {"error": "not found"})

    def handle_op(self, data: dict) -> None:
        try:
            result = bus.get().call(data.get("op", ""), None, **(data.get("args") or {}))
        except SystemExit as e:
            return self.reply(409, {"error": str(e)})
        except Exception as e:
            return self.reply(500, {"error": f"{type(e).__name__}: {e}"})
        self.reply(200, {"result": result})


def make(port: int = bus.PORT) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer(("127.0.0.1", port), BusHandler)
    bound = server.server_address[1]
    server.hosts = {f"127.0.0.1:{bound}", f"localhost:{bound}"}
    return server


def start(port: int = bus.PORT) -> ThreadingHTTPServer:
    """Take the bus for this process, then serve it to everyone else."""
    bus.become_server()
    server = make(port)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    bus.publish(server.server_address[1])
    return server
