"""The Port: one stdio MCP server per wired Session, with one tool, send, through which it does everything on the bus."""

import json
import os
import sys
import threading
import urllib.error
import urllib.request

PROTOCOL = "2025-11-25"
INSTRUCTIONS = ("This is the coordinator bus. Do everything on it with the send tool and a Message Type from the catalog. "
                "When a line starting BUS: says Messages are waiting, read them with type read.")


class Port:
    def __init__(self, bus_url: str, token: str, out=sys.stdout):
        self.bus_url = bus_url.rstrip("/")
        self.token = token
        self.out = out
        self.lock = threading.Lock()

    def write(self, message: dict) -> None:
        with self.lock:
            self.out.write(json.dumps(message) + "\n")
            self.out.flush()

    def api(self, path: str, body: dict, timeout: float = 30) -> dict:
        req = urllib.request.Request(self.bus_url + path, data=json.dumps(body).encode(), method="POST",
                                     headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return json.loads(resp.read() or b"{}")
        except urllib.error.HTTPError as e:
            try:
                return json.loads(e.read())
            except ValueError:
                return {"error": f"bus answered {e.code}"}

    def handle(self, msg: dict) -> None:
        method, mid = msg.get("method"), msg.get("id")
        if method == "initialize":
            self.write({"jsonrpc": "2.0", "id": mid, "result": {
                "protocolVersion": msg.get("params", {}).get("protocolVersion", PROTOCOL),
                "capabilities": {"tools": {}}, "serverInfo": {"name": "bus", "version": "1"}, "instructions": INSTRUCTIONS}})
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


SEND_TOOL = {
    "name": "send",
    "description": "Send a typed Message on the coordinator bus. The catalog in your instructions lists every Message Type "
                   "with when to use it and its body; the reply is the bus's answer.",
    "inputSchema": {"type": "object", "properties": {
        "type": {"type": "string", "description": "a Message Type from the catalog"},
        "body": {"type": "object", "description": "the body, matching that type's schema"}},
        "required": ["type", "body"]},
}


def render_catalog(catalog: dict, changed: bool = True) -> str:
    lines = [("The bus catalog changed. " if changed else "The bus catalog. ") + "Agent Types you can start with a start message:"]
    lines += [f"- {a['name']}: {a['description']}" for a in catalog["agents"]] or ["- (none)"]
    lines.append("Message Types you can send with the send tool (type, then body fields):")
    for t in catalog["messages"]:
        fields = ", ".join(f"{k}{'' if k in t['body']['required'] else '?'}" for k in t["body"]["properties"])
        lines.append(f"- {t['name']} ({fields}): {t['description']}")
    lines.append("Sessions on the bus now: " + (", ".join(catalog.get("sessions", [])) or "none") + ".")
    return "\n".join(lines)


def main() -> None:
    Port(os.environ["COORD_BUS"], os.environ["COORD_TOKEN"]).serve(sys.stdin)


if __name__ == "__main__":
    main()
