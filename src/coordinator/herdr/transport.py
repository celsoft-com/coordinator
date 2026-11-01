"""Herdr's socket: a JSON request out, and one JSON line back, or a stream of them. Knows nothing of Herdr's methods."""

import json
import socket
from pathlib import Path

SOCKET = Path.home() / ".config" / "herdr" / "herdr.sock"
TIMEOUT = 30


class HerdrError(RuntimeError):
    pass


class Transport:
    def __init__(self, sock: Path | None = None):
        self.sock = Path(sock) if sock else SOCKET

    def _open(self, method: str, params: dict, rid: str, timeout: float) -> socket.socket:
        s = socket.socket(socket.AF_UNIX)
        s.settimeout(timeout)
        try:
            s.connect(str(self.sock))
            s.sendall((json.dumps({"id": rid, "method": method, "params": params}) + "\n").encode())
        except OSError as e:
            s.close()
            raise HerdrError(f"{method}: Herdr's socket {self.sock}: {e}") from e
        return s

    def call(self, method: str, params: dict) -> dict:
        """One request; its result, or HerdrError with Herdr's own message."""
        with self._open(method, params, "1", TIMEOUT) as s, s.makefile("rb") as f:
            try:
                reply = json.loads(f.readline())
            except (OSError, ValueError) as e:
                raise HerdrError(f"{method}: no answer: {e}") from e
        if "error" in reply:
            raise HerdrError(f"{method}: {reply['error'].get('message', reply['error'])}")
        return reply.get("result", {})

    def stream(self, method: str, params: dict, stop):
        """Each JSON line Herdr sends after one request, until it hangs up or stop() is true."""
        # Raw reads with a timeout, so stop() is checked every second: a buffered reader cannot be read again once it times out.
        with self._open(method, params, "stream", 1.0) as s:
            buf = b""
            while not stop():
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
