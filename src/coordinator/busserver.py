"""The bus's own listener, on 127.0.0.1 only and never behind tailscale serve: every other process reaches the bus here."""
import hashlib
import json
import threading
import uuid
from http.server import ThreadingHTTPServer

from coordinator import actions, architect, bus, handoff, landings, registry, repair, runs, serving, toolargs
from coordinator import server as server_status

MAX_BODY = 1 << 20
PROTOCOL = "2025-06-18"
NO_ARGS = {"type": "object", "properties": {}, "additionalProperties": False}
# The bus's MCP tools: each is one op, called as the agent whose token the request carries.
TOOLS = {
    "whoami": ("Your own record on the bus: agent ID, role, Effort, lead, pane, checkout, and Session.", NO_ARGS),
    "where": ("Who runs where: every agent the bus knows, with its role, Effort, lead, Lifecycle, pane, checkout, and Session.", NO_ARGS),
    "talks_to": ("The agents you may talk to, each with how you are related: your lead, an agent you lead, open to all, or linked (the Architect, the Maintainer, and every Planner always reach each other).", NO_ARGS),
    "send": ("Send a message to an agent you talk to (see talks_to); to may be an agent ID or 'lead'. Pass expect (seconds) when you wait "
             "for a reply: an overdue one comes back to you as a Failure. Any message back from that agent counts as its reply. "
             "Pass urgent to wake an agent you lead (or its lead leads) at once, even while it works, to stop it building the wrong thing; never into a Dialog.",
             {"type": "object", "properties": {"to": {"type": "string"}, "text": {"type": "string"}, "ref": {"type": "string"}, "expect": {"type": "number"},
                                               "urgent": {"type": "boolean"}},
              "required": ["to", "text"], "additionalProperties": False}),
    "architect.ask": ("Ask the Architect a design question: the one way to ask it. It starts a fresh Architect for your question (or joins "
                      "your question already waiting or running), and its answer comes back to your Inbox. A plain send to the Architect is "
                      "filed: it starts nothing and is read only as context with its next run. Pass expect (seconds) to have an overdue answer raised to you.",
                      {"type": "object", "properties": {"text": {"type": "string"}, "expect": {"type": "number"}}, "required": ["text"], "additionalProperties": False}),
    "failures": ("Open Failures on the bus: what went wrong with an agent, or a reply overdue; each stays open until closed with what was done.",
                 {"type": "object", "properties": {"open_only": {"type": "boolean"}}, "additionalProperties": False}),
    "failure.close": ("Close Failures sent to you, saying what you did about them: one by id, many by ids (a range such as f12-f66 "
                      "takes every open one in it), or every open one about agent (of kind, when given), all with one note. A bulk close "
                      "closes each you may and names each you may not.",
                      {"type": "object", "properties": {"id": {"type": "string"}, "ids": {"type": "array", "items": {"type": "string"}},
                                                        "agent": {"type": "string"}, "kind": {"type": "string"}, "note": {"type": "string"}},
                       "required": ["note"], "additionalProperties": False}),
    "ack": ("Acknowledge a wake-up by its id (reading your inbox acknowledges it too).",
            {"type": "object", "properties": {"wake": {"type": "string"}}, "additionalProperties": False}),
    "inbox": ("Your unread messages from the bus, oldest first; reading them marks them read and acknowledges the wake-up. Pass all to see read ones too.",
              {"type": "object", "properties": {"all": {"type": "boolean"}}, "additionalProperties": False}),
    "instruct": ("Overwatcher only: give an agent an instruction it can trust as yours (or as Sean's words you pass on). The bus marks it "
                 "type instruction, verified, from you; it reaches any agent.",
                 {"type": "object", "properties": {"to": {"type": "string"}, "text": {"type": "string"}}, "required": ["to", "text"], "additionalProperties": False}),
    "architect.queue_drop": ("Overwatcher only: remove an item waiting or filed on the Architect Queue (its id, w<N>, from the Architect page), "
                             "never a running one, saying why. Its messages are never read by an Architect, any reply their sender waits for "
                             "is closed, the sender is told, and the Architect page's Journal logs it.",
                             {"type": "object", "properties": {"id": {"type": "string"}, "why": {"type": "string"}}, "required": ["id", "why"],
                              "additionalProperties": False}),
    "diagram.debt": ("Architect: every landed bus change DESIGN.md's diagram does not show yet, oldest first, each with its commits and bus files.", NO_ARGS),
    "diagram.clear": ("Architect: clear diagram debt once DESIGN.md shows a landed bus change as built (architect save clears the debt its run covered), or "
                      "confirm a landing needs no diagram change; give its id, or none for the debt your run covered (a debt run's own, else debt recorded before your run began), and a note saying why.",
                      {"type": "object", "properties": {"id": {"type": "string"}, "note": {"type": "string"}}, "required": ["note"], "additionalProperties": False}),
    "run.list": ("Long tool calls (runs r<N>) the bus keeps: yours, or every one for the Overwatcher; each with id, tool, key, caller (to), "
                 "state (running, overdue, done, refused, lost), its last step, and age in seconds. Pass live for only those still running or overdue.",
                 {"type": "object", "properties": {"live": {"type": "boolean"}}, "additionalProperties": False}),
    "pause.show": ("Whether the whole system is paused, and every Effort Sean has paused or stopped.", NO_ARGS),
}
# MCP tools that drive Herdr or git, or run one coord command (every other agent action, actions.py), here outside the bus lock as
# the agent the token names: name -> (description, schema, function taking the caller, with its token, first).
LOCAL = {**repair.TOOLS, **architect.TOOLS, **actions.TOOLS}
# An open stream rechecks the served tool list this often, writing a keepalive when nothing changed, so a gone client ends its thread.
KEEPALIVE = 15
# Claude Code retries a dropped stream twice, this far apart, so a server restart up to a bus client's own wait still reaches it.
RETRY_MS = bus.RESTART_WAIT * 1000 // 2
LIST_CHANGED = {"jsonrpc": "2.0", "method": "notifications/tools/list_changed"}
# A stopping server answers the requests it already took for up to this long before it exits and frees the bus lock.
DRAIN_SECONDS = 10


def listed() -> list:
    """The tools this server serves, as tools/list gives them."""
    tools = [*TOOLS.items(), *((n, (d, s)) for n, (d, s, _) in LOCAL.items())]
    return [{"name": n, "description": d, "inputSchema": s} for n, (d, s) in tools]


def tools_hash() -> str:
    return hashlib.sha256(json.dumps(listed(), sort_keys=True).encode()).hexdigest()[:16]


class BusHandler(serving.Handler):
    server_version = "coord-bus"
    kind = "bus"

    def caller(self) -> str:
        # Asked only once a client has gone: the agent its token or Session names, else the system's own processes.
        return (bus.get().call("identify", self.auth()) or {}).get("id") or "system"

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
            self.doing = f"op {data.get('op', '')}"
            return self.handle_op(data)
        if self.path == "/mcp":
            params = data.get("params") or {}
            self.doing = f"mcp {data.get('method', '')}" + (f" {params.get('name', '')}" if data.get("method") == "tools/call" else "")
            return self.handle_mcp(data)
        self.reply(404, {"error": "not found"})

    def do_GET(self) -> None:
        if self.headers.get("Host") not in self.server.hosts:
            return self.reply(400, {"error": "bad host"})
        if self.path != "/mcp" or "text/event-stream" not in (self.headers.get("Accept") or ""):
            self.send_response(405)
            self.send_header("Allow", "POST")
            self.send_header("Content-Length", "0")
            return self.end_headers()
        self.doing = "mcp stream"
        self.stream()

    def stream(self) -> None:
        """A Session's stream of server messages: every event id starts with the hash of the tool list it was sent under,
        so a Session reconnecting after a restart with a different list, or one open while the list changes, is told to list again."""
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.opened()
        seen = tools_hash()
        try:
            self.event(seen, None, RETRY_MS)
            if (self.headers.get("Last-Event-ID") or seen).split(".")[0] != seen:
                self.event(seen, LIST_CHANGED)
            while not self.server.streams.wait(KEEPALIVE):
                now = tools_hash()
                if now == seen:
                    self.wfile.write(b": keepalive\n\n")
                    continue
                seen = now
                self.event(seen, LIST_CHANGED)
        except OSError:
            pass

    def opened(self) -> None:
        # Only a Session that opens this stream gets changed tools by notice, so the Guard holds only it to the tools (agent.tools).
        token, _ = self.auth()
        if token:
            try:
                bus.get().call("agent.streamed", (token, None), token_digest=registry.digest(token))
            except Exception:
                pass

    def event(self, hashed: str, message: dict | None, retry: int | None = None) -> None:
        lines = [f"id: {hashed}.{uuid.uuid4().hex[:12]}"]
        if retry:
            lines.append(f"retry: {retry}")
        lines.append(f"data: {json.dumps(message) if message else ''}")
        self.wfile.write(("\n".join(lines) + "\n\n").encode())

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
            result = {"protocolVersion": requested, "capabilities": {"tools": {"listChanged": True}}, "serverInfo": {"name": "coordinator-bus", "version": "1"}}

        elif method == "ping":
            result = {}
        elif method == "tools/list":
            result = {"tools": listed()}
        elif method == "tools/call":
            params = message.get("params") or {}
            result = self.call_tool(params.get("name", ""), {} if params.get("arguments") is None else params.get("arguments"), token)
        else:
            return self.reply(200, {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"no method {method}"}})
        self.reply(200, {"jsonrpc": "2.0", "id": mid, "result": result})

    def call_tool(self, name: str, arguments: dict, token: str) -> dict:
        if name not in TOOLS and name not in LOCAL:
            return {"content": [{"type": "text", "text": f"no tool {name}"}], "isError": True}
        try:
            # Nothing runs on arguments that do not fit the tool's schema: a mismatch is refused, never spread or coerced.
            toolargs.check(name, (LOCAL.get(name) or TOOLS[name])[1], arguments)
            if name in LOCAL:
                caller = bus.get().call("identify", (token, None))
                caller = caller and {**caller, "token": token}
                # Checked here, so a call refused for its role or arguments is told at once, never by a later run message.
                effort = actions.check(name, caller, arguments) if name in actions.ACTIONS else None
                # Claude Code cuts a call off at 60 seconds, so a long one answers with its run id instead (runs.py).
                value = runs.call(name, caller, LOCAL[name][2], arguments, effort)
            else:
                value = bus.get().call(name, (token, None), **arguments)
        except (SystemExit, Exception) as e:
            return {"content": [{"type": "text", "text": runs.message(e)}], "isError": True}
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


class Streams:
    """The open streams' shared clock: each waits here between checks, and closing ends them all."""

    def __init__(self) -> None:
        self.cond = threading.Condition()
        self.closed = False

    def wait(self, seconds: float) -> bool:
        """Wait up to seconds; True once the server is closing."""
        with self.cond:
            if not self.closed:
                self.cond.wait(seconds)
            return self.closed

    def close(self) -> None:
        with self.cond:
            self.closed = True
            self.cond.notify_all()


class Answering:
    """The requests a server is answering, so a stopping one can finish them before it exits."""

    def __init__(self) -> None:
        self.cond = threading.Condition()
        self.count = 0

    def __enter__(self) -> None:
        with self.cond:
            self.count += 1

    def __exit__(self, *exc) -> None:
        with self.cond:
            self.count -= 1
            self.cond.notify_all()

    def drained(self, seconds: float) -> bool:
        with self.cond:
            return self.cond.wait_for(lambda: self.count == 0, seconds)


class BusServer(ThreadingHTTPServer):
    # Connections made while a restart holds the port wait in this queue for the next server (handoff.py).
    request_queue_size = 128

    # One thread per open stream, one per Session with the bus MCP tools, besides one per request.
    def __init__(self, port: int) -> None:
        held = handoff.take(port)
        super().__init__(("127.0.0.1", port), BusHandler, bind_and_activate=held is None)
        if held:
            self.socket.close()
            self.socket = held
            self.server_address = held.getsockname()
            self.server_name, self.server_port = self.server_address
        bound = self.server_address[1]
        self.hosts = {f"127.0.0.1:{bound}", f"localhost:{bound}"}
        self.streams = Streams()
        self.answering = Answering()

    def process_request(self, request, client_address) -> None:
        # Counted as it is accepted, in the accept loop, so a stopping server's drain also waits for a connection it accepted
        # whose handler has not started yet; counted later, the process could exit under it and reset its caller.
        self.answering.__enter__()
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.answering.__exit__()
            raise

    def process_request_thread(self, request, client_address) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.answering.__exit__()

    def shutdown(self) -> None:
        self.streams.close()
        super().shutdown()

    def hand_off(self) -> bool:
        """Stop accepting, give the listening socket to a restart holding the port, and finish the requests already taken;
        True when a restart took it, so callers meanwhile wait for the next server instead of being refused."""
        self.shutdown()
        given = handoff.give(self.socket)
        self.answering.drained(DRAIN_SECONDS)
        return given


def make(port: int = bus.PORT) -> BusServer:
    return BusServer(port)


def start(port: int = bus.PORT) -> BusServer:
    """Take the bus for this process, then serve it to everyone else; refused loudly, before anything else starts, when its
    own port does not answer a bus op, so no server ever serves the page while its bus port turns every caller away."""
    bus.become_server()
    server = make(port)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    if why := server_status.answers(server.server_address[1]):
        server.shutdown()
        server.server_close()
        raise SystemExit(f"the bus server on port {server.server_address[1]} does not answer its own bus op ({why}); not serving")
    # The bus wakes agents itself: one waker, here, beside the state it reads.
    from coordinator import jobs, wake
    # A wake-up typed before this start had no server to acknowledge it with, so it is typed again, never raised as missed.
    bus.call("wake.restarted")
    # A long tool call cut off by the restart never answers, so its caller is told now (runs.py).
    runs.restarted()
    # A Landing a stopped server left unfinished is finished past its fast-forward, else refused with main untouched (landings.py).
    landings.restarted()
    threading.Thread(target=wake.loop, daemon=True).start()
    # Server jobs run beside the waker, each in its own thread, never inside its loop.
    jobs.start()
    bus.publish(server.server_address[1])
    return server
