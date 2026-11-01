"""Herdr: its CLI for actions, its socket API for events."""

import json
import os
import socket
import subprocess
from pathlib import Path

SOCKET = Path.home() / ".config" / "herdr" / "herdr.sock"


class HerdrError(RuntimeError):
    pass


class Herdr:
    def __init__(self, session: str | None = None):
        self.session = session

    def cli(self, *args: str, timeout: float = 30) -> dict:
        cmd = ["herdr", *(["--session", self.session] if self.session else []), *args]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        except (OSError, subprocess.TimeoutExpired) as e:
            raise HerdrError(f"herdr {' '.join(args)}: {e}") from e
        out = proc.stdout.strip()
        try:
            data = json.loads(out) if out else {}
        except ValueError:
            data = {"text": out}
        if proc.returncode or "error" in data:
            raise HerdrError(f"herdr {' '.join(args)}: {data.get('error') or proc.stderr.strip() or out}")
        return data.get("result", data)

    def panes(self) -> list[dict]:
        return self.cli("pane", "list").get("panes", [])

    def new_tab(self, workspace: str | None, cwd: str, label: str) -> str:
        args = ["tab", "create", "--cwd", cwd, "--label", label, "--no-focus"]
        if workspace:
            args += ["--workspace", workspace]
        result = self.cli(*args)
        pane_id = (result.get("root_pane") or {}).get("pane_id")
        if not pane_id:
            raise HerdrError(f"tab create gave no pane: {result}")
        return pane_id

    def run(self, pane: str, command: str) -> None:
        self.cli("pane", "run", pane, command)

    def keys(self, pane: str, *keys: str) -> None:
        for key in keys:
            self.cli("pane", "send-keys", pane, key)

    def text(self, pane: str, text: str) -> None:
        self.cli("pane", "send-text", pane, text)

    def read(self, pane: str) -> str:
        cmd = ["herdr", *(["--session", self.session] if self.session else []), "pane", "read", pane]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        return proc.stdout

    def close(self, pane: str) -> None:
        self.cli("pane", "close", pane)

    def events(self, subscriptions: list[dict], stop=None):
        """Yield Herdr events for the subscriptions until the connection ends or stop() is true."""
        if self.session:
            raise HerdrError("events for a named Herdr session are not built yet")
        s = socket.socket(socket.AF_UNIX)
        s.connect(str(SOCKET))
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
