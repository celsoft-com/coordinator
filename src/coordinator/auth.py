"""Pairing Sean's browser with the Web Page: one-time codes, 30-day cookies, CSRF tokens."""

import hashlib
import hmac
import json
import secrets
import threading
import time
from pathlib import Path

CODE_MINUTES = 10
CODE_TRIES = 5
SESSION_DAYS = 30
COOKIE = "coord_session"
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


class Auth:
    def __init__(self, folder: Path):
        self.folder = folder
        self.lock = threading.Lock()

    def _read(self, name: str, default):
        path = self.folder / name
        return json.loads(path.read_text()) if path.exists() else default

    def _write(self, name: str, data) -> None:
        self.folder.mkdir(parents=True, exist_ok=True)
        path = self.folder / name
        path.write_text(json.dumps(data))
        path.chmod(0o600)

    def new_code(self) -> str:
        code = "".join(secrets.choice(ALPHABET) for _ in range(8))
        with self.lock:
            self._write("pairing.json", {"hash": _hash(code), "expires": time.time() + CODE_MINUTES * 60, "tries": 0})
        return code

    def redeem(self, code: str) -> str | None:
        with self.lock:
            pairing = self._read("pairing.json", None)
            if not pairing or time.time() > pairing["expires"]:
                return None
            if not hmac.compare_digest(pairing["hash"], _hash(code.strip().upper())):
                pairing["tries"] += 1
                if pairing["tries"] >= CODE_TRIES:
                    (self.folder / "pairing.json").unlink()
                else:
                    self._write("pairing.json", pairing)
                return None
            (self.folder / "pairing.json").unlink()
            token = secrets.token_urlsafe(32)
            sessions = {h: s for h, s in self._read("sessions.json", {}).items() if s["expires"] > time.time()}
            sessions[_hash(token)] = {"expires": time.time() + SESSION_DAYS * 86400}
            self._write("sessions.json", sessions)
            return token

    def valid(self, token: str | None) -> bool:
        session = self._read("sessions.json", {}).get(_hash(token)) if token else None
        return bool(session) and session["expires"] > time.time()

    def revoke(self) -> None:
        with self.lock:
            self._write("sessions.json", {})

    def csrf(self, token: str) -> str:
        with self.lock:
            if not (self.folder / "secret").exists():
                self._write("secret", secrets.token_hex(32))
        return hmac.new((self.folder / "secret").read_text().encode(), token.encode(), "sha256").hexdigest()
