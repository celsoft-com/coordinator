"""The bus: every Session and Message, held in memory under one lock and saved atomically on every change."""

import hashlib
import json
import os
import threading
from pathlib import Path

from coordinator.paths import now

KEEP_MESSAGES = 5000
SEAN = "sean"


class Unknown(LookupError):
    pass


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class Bus:
    def __init__(self, path: Path | None):
        self.path = path
        self.cond = threading.Condition()
        self.state = {"sessions": {}, "messages": [], "seq": 0, "catalog": 1}
        if path and path.exists():
            self.state.update(json.loads(path.read_text()))

    # Saving and waiting

    def _save(self) -> None:
        if not self.path:
            return
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        with open(tmp, "w") as f:
            json.dump(self.state, f, indent=1)
            f.flush()
            os.fsync(f.fileno())
        tmp.replace(self.path)

    def _changed(self) -> None:
        self._save()
        self.cond.notify_all()

    def snapshot(self) -> dict:
        with self.cond:
            return json.loads(json.dumps(self.state))

    # Sessions

    def session(self, sid: str) -> dict:
        with self.cond:
            s = self.state["sessions"].get(sid)
            if not s:
                raise Unknown(f"no Session named {sid!r}")
            return dict(s)

    def sessions(self) -> list[dict]:
        with self.cond:
            return [dict(s) for s in self.state["sessions"].values()]

    def add_session(self, sid: str, **fields) -> dict:
        with self.cond:
            record = {"id": sid, "started": now(), "ended": None, "herdr": "starting", "status": None, "status_at": None,
                      "catalog_seen": 0, **fields}
            self.state["sessions"][sid] = record
            self._changed()
            return dict(record)

    def update_session(self, sid: str, **fields) -> None:
        with self.cond:
            s = self.state["sessions"].get(sid)
            if not s:
                raise Unknown(f"no Session named {sid!r}")
            if any(s.get(k) != v for k, v in fields.items()):
                s.update(fields)
                self._changed()

    def by_token(self, token: str) -> dict | None:
        h = token_hash(token)
        with self.cond:
            for s in self.state["sessions"].values():
                if s.get("token") == h and not s.get("ended"):
                    return dict(s)
        return None

    def by_claude_session(self, cs: str) -> dict | None:
        with self.cond:
            for s in self.state["sessions"].values():
                if s.get("claude_session") == cs:
                    return dict(s)
        return None

    def next_name(self, prefix: str) -> str:
        with self.cond:
            n = 1
            while f"{prefix}-{n}" in self.state["sessions"]:
                n += 1
            return f"{prefix}-{n}"

    # Messages

    def record(self, sender: str, to: str, type_name: str, body: dict, **extra) -> dict:
        with self.cond:
            self.state["seq"] += 1
            msg = {"id": self.state["seq"], "at": now(), "from": sender, "to": to, "type": type_name, "body": body,
                   "delivered": None, **extra}
            self.state["messages"].append(msg)
            del self.state["messages"][:-KEEP_MESSAGES]
            self._changed()
            return dict(msg)

    def pending(self, sid: str) -> list[dict]:
        with self.cond:
            return [dict(m) for m in self.state["messages"] if m["to"] == sid and not m["delivered"]]

    def deliver(self, sid: str, ids: list[int]) -> None:
        with self.cond:
            wanted = set(ids)
            for m in self.state["messages"]:
                if m["id"] in wanted and m["to"] == sid and not m["delivered"]:
                    m["delivered"] = now()
            self._changed()

    def wait_pending(self, sid: str, timeout: float) -> tuple[list[dict], bool]:
        """Undelivered Messages for a Session, and whether it has not yet seen the current catalog, waiting up to timeout."""
        with self.cond:
            def ready():
                s = self.state["sessions"].get(sid, {})
                return s.get("catalog_seen", 0) < self.state["catalog"] or any(
                    m["to"] == sid and not m["delivered"] for m in self.state["messages"])
            self.cond.wait_for(ready, timeout)
            s = self.state["sessions"].get(sid, {})
            return [dict(m) for m in self.state["messages"] if m["to"] == sid and not m["delivered"]], \
                s.get("catalog_seen", 0) < self.state["catalog"]

    def catalog_seen(self, sid: str) -> None:
        with self.cond:
            self.state["sessions"][sid]["catalog_seen"] = self.state["catalog"]
            self._changed()

    def stored_settings(self) -> dict:
        with self.cond:
            return dict(self.state.get("settings", {}))

    def set_settings(self, changes: dict) -> None:
        with self.cond:
            self.state.setdefault("settings", {}).update(changes)
            self._changed()

    def catalog_version(self) -> int:
        with self.cond:
            return self.state["catalog"]

    def bump_catalog(self) -> None:
        with self.cond:
            self.state["catalog"] += 1
            self._changed()
