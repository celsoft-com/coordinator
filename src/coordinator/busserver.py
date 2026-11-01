"""The bus's own listener, on 127.0.0.1 only and never behind tailscale serve: every other process reaches the bus here."""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from coordinator import architect, bus, repair

MAX_BODY = 1 << 20
PROTOCOL = "2025-06-18"
NO_ARGS = {"type": "object", "properties": {}, "additionalProperties": False}
# The bus's MCP tools: each is one op, called as the agent whose token the request carries.
TOOLS = {
    "whoami": ("Your own record on the bus: agent ID, role, Effort, lead, pane, checkout, and Session.", NO_ARGS),
    "where": ("Who runs where: every agent the bus knows, with its role, Effort, lead, Lifecycle, pane, checkout, and Session.", NO_ARGS),
    "talks_to": ("The agents you may talk to, each with how you are related: your lead, an agent you lead, open to all, or linked (the Architect, the Maintainer, and every Planner always reach each other).", NO_ARGS),
    "send": ("Send a message to an agent you talk to (see talks_to); to may be an agent ID or 'lead'. Pass expect (seconds) when you wait "
             "for a reply: an overdue one comes back to you as a Failure. Any message back from that agent counts as its reply.",
             {"type": "object", "properties": {"to": {"type": "string"}, "text": {"type": "string"}, "ref": {"type": "string"}, "expect": {"type": "number"}},
              "required": ["to", "text"], "additionalProperties": False}),
    "failures": ("Open Failures on the bus: what went wrong with an agent, or a reply overdue; each stays open until closed with what was done.",
                 {"type": "object", "properties": {"open_only": {"type": "boolean"}}, "additionalProperties": False}),
    "failure.close": ("Close a Failure sent to you, saying what you did about it.",
                      {"type": "object", "properties": {"id": {"type": "string"}, "note": {"type": "string"}}, "required": ["id", "note"], "additionalProperties": False}),
    "ack": ("Acknowledge a wake-up by its id (reading your inbox acknowledges it too).",
            {"type": "object", "properties": {"wake": {"type": "string"}}, "additionalProperties": False}),
    "inbox": ("Your unread messages from the bus, oldest first; reading them marks them read and acknowledges the wake-up. Pass all to see read ones too.",
              {"type": "object", "properties": {"all": {"type": "boolean"}}, "additionalProperties": False}),
    "instruct": ("Overwatcher only: give an agent an instruction it can trust as yours (or as Sean's words you pass on). The bus marks it "
                 "type instruction, verified, from you; it reaches any agent.",
                 {"type": "object", "properties": {"to": {"type": "string"}, "text": {"type": "string"}}, "required": ["to", "text"], "additionalProperties": False}),
    "diagram.debt": ("Architect: every landed bus change DESIGN.md's diagram does not show yet, oldest first, each with its commits and bus files.", NO_ARGS),
    "diagram.clear": ("Architect: clear diagram debt once DESIGN.md shows a landed bus change as built (architect save clears all of it), or "
                      "confirm a landing needs no diagram change; give its id, or none for every open one, and a note saying why.",
                      {"type": "object", "properties": {"id": {"type": "string"}, "note": {"type": "string"}}, "required": ["note"], "additionalProperties": False}),
    "pause.show": ("Whether the whole system is paused, and every Effort Sean has paused or stopped.", NO_ARGS),
}
# MCP tools that drive Herdr or git, run here outside the bus lock as the agent the token names: name -> (description, schema, function).
LOCAL = {**repair.TOOLS, **architect.TOOLS}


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
        if self.path == "/mcp":
            return self.handle_mcp(data)
        self.reply(404, {"error": "not found"})

    def do_GET(self) -> None:
        # No server-to-client stream: tools answer within their own request.
        self.send_response(405)
        self.send_header("Allow", "POST")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def handle_mcp(self, message: dict) -> None:
        # Connecting and listing tools need no token, so a Session whose token is not written yet still gets the tools;
        # a tool call without one is a 401, on which Claude Code re-runs the server's headersHelper and tries once more.
        token, _ = self.auth()
        method, mid = message.get("method", ""), message.get("id")
        if method == "tools/call" and not self.known(token):
            return self.reply(401, {"error": "every bus MCP tool call carries the token its agent was last launched with"})
        if mid is None:
            self.send_response(202)
            self.send_header("Content-Length", "0")
            return self.end_headers()
        if method == "initialize":
            requested = (message.get("params") or {}).get("protocolVersion") or PROTOCOL
            result = {"protocolVersion": requested, "capabilities": {"tools": {}}, "serverInfo": {"name": "coordinator-bus", "version": "1"}}
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            listed = [*TOOLS.items(), *((n, (d, s)) for n, (d, s, _) in LOCAL.items())]
            result = {"tools": [{"name": n, "description": d, "inputSchema": s} for n, (d, s) in listed]}
        elif method == "tools/call":
            params = message.get("params") or {}
            result = self.call_tool(params.get("name", ""), params.get("arguments") or {}, token)
        else:
            return self.reply(200, {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"no method {method}"}})
        self.reply(200, {"jsonrpc": "2.0", "id": mid, "result": result})

    def call_tool(self, name: str, arguments: dict, token: str) -> dict:
        if name not in TOOLS and name not in LOCAL:
            return {"content": [{"type": "text", "text": f"no tool {name}"}], "isError": True}
        try:
            if name in LOCAL:
                value = LOCAL[name][2](bus.get().call("identify", (token, None)), **arguments)
            else:
                value = bus.get().call(name, (token, None), **arguments)
        except SystemExit as e:
            return {"content": [{"type": "text", "text": str(e)}], "isError": True}
        except TypeError as e:
            return {"content": [{"type": "text", "text": f"bad arguments: {e}"}], "isError": True}
        except Exception as e:
            return {"content": [{"type": "text", "text": f"{type(e).__name__}: {e}"}], "isError": True}
        return {"content": [{"type": "text", "text": json.dumps(value, ensure_ascii=False)}], "isError": False}

    def known(self, token: str | None) -> bool:
        try:
            return bool(token) and bool(bus.get().call("identify", (token, None)))
        except SystemExit:
            return False

    def auth(self) -> tuple:
        header = self.headers.get("Authorization", "")
        return (header[7:] if header.startswith("Bearer ") else None, self.headers.get("X-Coord-Session"))

    def handle_op(self, data: dict) -> None:
        # Only the Web Page, which holds the bus in this same process, sends as Sean; no request from outside may.
        if "sean" in (data.get("args") or {}):
            return self.reply(409, {"error": "only the Web Page sends as Sean"})
        try:
            result = bus.get().call(data.get("op", ""), self.auth(), **(data.get("args") or {}))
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
    # The bus wakes agents itself: one waker, here, beside the state it reads.
    from coordinator import jobs, wake
    # A wake-up typed before this start had no server to acknowledge it with, so it is typed again, never raised as missed.
    bus.call("wake.restarted")
    threading.Thread(target=wake.loop, daemon=True).start()
    # Server jobs run beside the waker, each in its own thread, never inside its loop.
    jobs.start()
    bus.publish(server.server_address[1])
    return server
