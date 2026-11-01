"""Herdr through its socket API only: requests and event subscriptions, never the herdr command."""

import json
import os
import socket
from pathlib import Path

SOCKET = Path.home() / ".config" / "herdr" / "herdr.sock"
TIMEOUT = 30


class HerdrError(RuntimeError):
    pass


class Herdr:
    def __init__(self, sock: Path | None = None):
        self.sock = Path(sock) if sock else SOCKET

    def _connect(self) -> socket.socket:
        s = socket.socket(socket.AF_UNIX)
        try:
            s.connect(str(self.sock))
        except OSError as e:
            s.close()
            raise HerdrError(f"Herdr's socket {self.sock}: {e}") from e
        return s

    def call(self, method: str, params: dict | None = None, timeout: float = TIMEOUT) -> dict:
        s = self._connect()
        s.settimeout(timeout)
        try:
            s.sendall((json.dumps({"id": "1", "method": method, "params": params or {}}) + "\n").encode())
            buf = b""
            while b"\n" not in buf:
                chunk = s.recv(65536)
                if not chunk:
                    break
                buf += chunk
        except OSError as e:
            raise HerdrError(f"{method}: {e}") from e
        finally:
            s.close()
        try:
            reply = json.loads(buf.split(b"\n", 1)[0])
        except ValueError as e:
            raise HerdrError(f"{method}: no answer") from e
        if "error" in reply:
            raise HerdrError(f"{method}: {reply['error'].get('message', reply['error'])}")
        return reply.get("result", {})

    def panes(self) -> list[dict]:
        return self.call("pane.list").get("panes", [])

    def new_tab(self, workspace: str | None, cwd: str, label: str) -> str:
        result = self.call("tab.create", {"workspace_id": workspace, "cwd": cwd, "label": label, "focus": False})
        pane_id = (result.get("root_pane") or {}).get("pane_id")
        if not pane_id:
            raise HerdrError(f"tab.create gave no pane: {result}")
        return pane_id

    def run(self, pane: str, command: str) -> None:
        self.call("pane.send_input", {"pane_id": pane, "text": command, "keys": ["Enter"]})

    def keys(self, pane: str, *keys: str) -> None:
        self.call("pane.send_keys", {"pane_id": pane, "keys": list(keys)})

    def text(self, pane: str, text: str) -> None:
        self.call("pane.send_input", {"pane_id": pane, "text": text})

    def read(self, pane: str) -> str:
        return self.call("pane.read", {"pane_id": pane, "source": "visible"}).get("read", {}).get("text", "")

    def close(self, pane: str) -> None:
        self.call("pane.close", {"pane_id": pane})

    def prompt(self, pane: str, text: str, wait_ms: int | None = None) -> dict:
        """Submit text to the agent in a pane; Herdr refuses it (agent_blocked) while a Dialog is open."""
        params = {"target": pane, "text": text}
        if wait_ms:
            params["wait"] = {"timeout_ms": wait_ms}
        return self.call("agent.prompt", params, timeout=(wait_ms or 0) / 1000 + TIMEOUT)

    def events(self, subscriptions: list[dict], stop=None):
        """Yield Herdr events for the subscriptions until the connection ends or stop() is true."""
        s = self._connect()
        s.settimeout(1.0)
        try:
            s.sendall((json.dumps({"id": "sub", "method": "events.subscribe", "params": {"subscriptions": subscriptions}}) + "\n").encode())
            buf = b""
            while not (stop and stop()):
                try:
                    chunk = s.recv(65536)
                except socket.timeout:
                    continue
                if not chunk:
                    return
                buf += chunk
                while b"\n" in buf:
                    line, buf = buf.split(b"\n", 1)
                    if line.strip():
                        yield json.loads(line)
        finally:
            s.close()


def here() -> tuple[str | None, str | None]:
    """The Herdr pane and workspace this process runs in."""
    return os.environ.get("HERDR_PANE_ID"), os.environ.get("HERDR_WORKSPACE_ID")
