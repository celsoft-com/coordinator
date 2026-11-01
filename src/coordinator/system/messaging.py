"""Acting on typed Messages: each Message Type's body is handled by the one method registered for it."""

from collections.abc import Callable

from coordinator import messages
from coordinator.bus import Bus, Unknown
from coordinator.messages import Body, ReadBody, ResumeBody, SendBody, StartBody, StatusBody, StopBody
from coordinator.model import BUS, SEAN, now
from coordinator.system.catalog import Catalogs
from coordinator.system.errors import Refused
from coordinator.system.launcher import Launcher
from coordinator.system.waker import Waker


class Messaging:
    def __init__(self, bus: Bus, launcher: Launcher, catalogs: Catalogs, waker: Waker):
        self.bus, self.launcher, self.catalogs, self.waker = bus, launcher, catalogs, waker
        self.handlers: dict[type[Body], Callable[[str, Body], dict]] = {
            SendBody: self._message, StartBody: self._start, StopBody: self._stop, ResumeBody: self._resume, StatusBody: self._status, ReadBody: self._read}

    def send(self, sender: str, type_name: str, body: dict) -> dict:
        """Act on one typed Message from a Session (or sean) and return the bus's answer."""
        parsed = messages.parse(type_name, body)
        return self.handlers[type(parsed)](sender, parsed)

    def _message(self, sender: str, body: SendBody) -> dict:
        if body.to != SEAN:
            self._live(body.to)
        msg = self.bus.record(sender, body.to, "message", body.model_dump())
        return {"sent": msg.id, "to": body.to}

    def _start(self, sender: str, body: StartBody) -> dict:
        sid = self.launcher.start(body.type, body.key, body.task, parent=sender, repo=body.repo)
        self.bus.record(sender, BUS, "start", body.model_dump(exclude_none=True), started=sid)
        return {"started": sid, "key": body.key}

    def _stop(self, sender: str, body: StopBody) -> dict:
        self.launcher.stop(body.to)
        self.bus.record(sender, BUS, "stop", body.model_dump())
        return {"stopping": body.to}

    def _resume(self, sender: str, body: ResumeBody) -> dict:
        self.launcher.resume(body.to)
        self.bus.record(sender, BUS, "resume", body.model_dump())
        return {"resuming": body.to}

    def _status(self, sender: str, body: StatusBody) -> dict:
        self.bus.update_session(sender, status=body.text, status_at=now())
        self.bus.record(sender, BUS, "status", body.model_dump())
        return {"status": body.text}

    def _read(self, sender: str, body: ReadBody) -> dict:
        pending = self.bus.pending(sender)
        self.bus.deliver(sender, [m.id for m in pending], now())
        self.waker.read(sender)
        out = {"messages": [{"id": m.id, "from": m.sender, "from_key": self.bus.key_of(m.sender), "type": m.type, "body": m.body, "at": m.at}
                            for m in pending]}
        me = self.bus.session(sender)
        if me.catalog_seen < self.bus.catalog_version():
            out["catalog"] = self.catalogs.current().render()
            self.bus.catalog_seen(sender)
        return out

    def _live(self, sid: str) -> None:
        try:
            s = self.bus.session(sid)
        except Unknown as e:
            raise Refused(str(e)) from e
        if not s.is_live:
            raise Refused(f"{sid} ended at {s.ended}")
