"""The Port: one stdio MCP server per wired Session, with one tool, send, through which it does everything on the bus."""

import json
import os

import httpx
from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

INSTRUCTIONS = ("This is the coordinator bus. Do everything on it with the send tool and a Message Type from the catalog. "
                "When a line starting BUS: says Messages are waiting, read them with type read.")
SEND = ("Send a typed Message on the coordinator bus. The catalog in your instructions lists every Message Type with when to "
        "use it and its body; the reply is the bus's answer.")


def build(bus_url: str, token: str) -> MCPServer:
    server = MCPServer("bus", instructions=INSTRUCTIONS)
    client = httpx.Client(base_url=bus_url, headers={"Authorization": f"Bearer {token}"}, timeout=30)

    @server.tool(description=SEND)
    def send(type: str, body: dict) -> str:
        """type: a Message Type from the catalog. body: the body, matching that type's schema."""
        try:
            reply = client.post("/api/send", json={"type": type, "body": body}).json()
        except httpx.HTTPError as e:
            raise ToolError(f"the bus is unreachable: {e}") from e
        if "error" in reply:
            raise ToolError(reply["error"])
        return json.dumps(reply)

    return server


def main() -> None:
    build(os.environ["COORD_BUS"], os.environ["COORD_TOKEN"]).run("stdio")


if __name__ == "__main__":
    main()
