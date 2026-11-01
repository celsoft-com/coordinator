"""The Channel: one stdio MCP server per wired Session, with one tool (send) and every Message pushed into the Session."""

import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request

PROTOCOL = "2025-11-25"
POLL_SECONDS = 25
INSTRUCTIONS = ("This is the coordinator bus. Other Sessions' Messages arrive as <channel source=\"bus\"> events; the "
                "catalog of Agent Types and Message Types arrives the same way and again whenever it changes. Act on "
                "everything with the send tool.")


class Channel:
    def __init__(self, bus_url: str, token: str, out=sys.stdout):
        self.bus_url = bus_url.rstrip("/")
        self.token = token
        self.out = out
        self.lock = threading.Lock()
        self.stopped = False

    def write(self, message: dict) -> None:
        with self.lock:
            self.out.write(json.dumps(message) + "\n")
            self.out.flush()

    def api(self, path: str, body: dict | None = None, timeout: float = 30) -> dict:
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.bus_url + path, data=data, method="POST" if data is not None else "GET",
                                     headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read() or b"{}")
        except urllib.error.HTTPError as e:
            try:
                return json.loads(e.read())
            except ValueError:
                return {"error": f"bus answered {e.code}"}

    # Pushing into the Session

    def push(self, content: str, meta: dict) -> None:
        self.write({"jsonrpc": "2.0", "method": "notifications/claude/channel",
                    "params": {"content": content, "meta": {k: str(v) for k, v in meta.items()}}})

    def deliver(self, events: list[dict]) -> list[int]:
        ids = []
        for event in events:
            if event["kind"] == "catalog":
                self.push(render_catalog(event), {"kind": "catalog"})
            else:
                self.push(render_message(event), {"kind": "message", "sender": event["from"], "type": event["type"], "msg_id": event["id"]})
                ids.append(event["id"])
        return ids

    def poll(self) -> None:
        while not self.stopped:
            try:
                got = self.api(f"/api/next?wait={POLL_SECONDS}", timeout=POLL_SECONDS + 10)
            except (OSError, ValueError):
                time.sleep(3)
                continue
            if "error" in got:
                time.sleep(3)
                continue
            ids = self.deliver(got.get("events", []))
            if ids or got.get("catalog"):
                self.api("/api/ack", {"ids": ids, "catalog": got.get("catalog")})

    # MCP

    def handle(self, msg: dict) -> None:
        method, mid = msg.get("method"), msg.get("id")
        if method == "initialize":
            self.write({"jsonrpc": "2.0", "id": mid, "result": {
                "protocolVersion": msg.get("params", {}).get("protocolVersion", PROTOCOL),
                "capabilities": {"experimental": {"claude/channel": {}}, "tools": {}},
                "serverInfo": {"name": "bus", "version": "1"}, "instructions": INSTRUCTIONS}})
        elif method == "notifications/initialized":
            threading.Thread(target=self.poll, daemon=True).start()
        elif method == "tools/list":
            self.write({"jsonrpc": "2.0", "id": mid, "result": {"tools": [SEND_TOOL]}})
        elif method == "tools/call":
            args = msg.get("params", {}).get("arguments", {})
            try:
                result = self.api("/api/send", {"type": args.get("type"), "body": args.get("body") or {}})
            except OSError as e:
                result = {"error": f"the bus is unreachable: {e}"}
            self.write({"jsonrpc": "2.0", "id": mid, "result": {
                "content": [{"type": "text", "text": json.dumps(result)}], "isError": "error" in result}})
        elif mid is not None:
            self.write({"jsonrpc": "2.0", "id": mid, "result": {}})

    def serve(self, lines) -> None:
        for raw in lines:
            if raw.strip():
                try:
                    self.handle(json.loads(raw))
                except ValueError:
                    continue
        self.stopped = True


SEND_TOOL = {
    "name": "send",
    "description": "Send a typed Message on the coordinator bus. The catalog pushed by this channel lists every Message "
                   "Type with when to use it and its body; the reply is the bus's answer.",
    "inputSchema": {"type": "object", "properties": {
        "type": {"type": "string", "description": "a Message Type from the catalog"},
        "body": {"type": "object", "description": "the body, matching that type's schema"}},
        "required": ["type", "body"]},
}


def render_message(event: dict) -> str:
    body = event["body"]
    if event["type"] == "message":
        return f"From {event['from']}: {body.get('text', '')}"
    return f"{event['type']} from {event['from']}: {json.dumps(body)}"


def render_catalog(event: dict, changed: bool = True) -> str:
    lines = [("The bus catalog changed. " if changed else "The bus catalog. ") + "Agent Types you can start with a start message:"]
    lines += [f"- {a['name']}: {a['description']}" for a in event["agents"]] or ["- (none)"]
    lines.append("Message Types you can send with the send tool (type, then body fields):")
    for t in event["messages"]:
        fields = ", ".join(f"{k}{'' if k in t['body']['required'] else '?'}" for k in t["body"]["properties"])
        lines.append(f"- {t['name']} ({fields}): {t['description']}")
    lines.append("Sessions on the bus now: " + (", ".join(event.get("sessions", [])) or "none") + ".")
    return "\n".join(lines)


def main() -> None:
    Channel(os.environ["COORD_BUS"], os.environ["COORD_TOKEN"]).serve(sys.stdin)


if __name__ == "__main__":
    main()
