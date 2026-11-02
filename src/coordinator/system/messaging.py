"""Acting on typed Messages, sent by a lane address or sean: each Message Type's body is handled by the one method registered for it."""

from collections.abc import Callable

from coordinator import messages
from coordinator.bus import Bus
from coordinator.messages import (AdoptBody, Body, IssueAskBody, IssueAssignBody, IssueCloseBody, IssueCommentBody, IssueHandOverBody, IssueKeepBody,
                                  IssueMoveBody, IssueOpenBody, IssueReleaseBody, IssuesBody, IssueTakeBody, ReadBody, ResumeBody, SendBody, StartBody, StatusBody, StopBody)
from coordinator.model import BUS, SEAN, Issue, now
from coordinator.system.catalog import Catalogs
from coordinator.system.errors import Refused
from coordinator.system.issues import Issues
from coordinator.system.lanes import Lanes
from coordinator.system.launcher import Launcher
from coordinator.system.waker import Waker

CATALOG = "catalog"


class Messaging:
    def __init__(self, bus: Bus, launcher: Launcher, lanes: Lanes, issues: Issues, catalogs: Catalogs, waker: Waker):
        self.bus, self.launcher, self.lanes, self.issues, self.catalogs, self.waker = bus, launcher, lanes, issues, catalogs, waker
        self.handlers: dict[type[Body], Callable[[str, Body], dict]] = {
            AdoptBody: self._adopt, SendBody: self._message, StartBody: self._start, StopBody: self._stop, ResumeBody: self._resume, StatusBody: self._status,
            ReadBody: self._read, IssueOpenBody: self._issue_open, IssueTakeBody: self._issue_take, IssueAssignBody: self._issue_assign, IssueAskBody: self._issue_ask,
            IssueHandOverBody: self._issue_hand_over, IssueKeepBody: self._issue_keep, IssueReleaseBody: self._issue_release,
            IssueCommentBody: self._issue_comment, IssueCloseBody: self._issue_close, IssuesBody: self._issues, IssueMoveBody: self._issue_move}

    def send(self, sender: str, type_name: str, body: dict) -> dict:
        """Act on one typed Message from a lane address (or sean) and return the bus's answer."""
        parsed = messages.parse(type_name, body)
        return self.handlers[type(parsed)](sender, parsed)

    def announce_catalog(self) -> None:
        """Tell every lane with an agent running that the catalog changed; each hears of it with its next read."""
        for s in self.bus.sessions():
            if s.is_live and s.address:
                self.bus.record(BUS, s.address, CATALOG, {})

    # Messages and lanes

    def _message(self, sender: str, body: SendBody) -> dict:
        if body.about:
            self.issues.exists(body.about)
        if body.to != SEAN:
            self.lanes.known(body.to)
        msg = self.bus.record(sender, body.to, "message", body.model_dump(exclude_none=True))
        if body.to != SEAN and not self.bus.live_at(body.to):
            self.lanes.bring_up(body.to)
            return {"sent": msg.id, "to": body.to, "held": "no agent is running there, so the bus is bringing the lane back up"}
        return {"sent": msg.id, "to": body.to}

    def _start(self, sender: str, body: StartBody) -> dict:
        session = self.launcher.start(body.type, body.key, body.task, parent=sender, repo=body.repo)
        self.bus.record(sender, BUS, "start", body.model_dump(exclude_none=True), started=session.address)
        return {"started": session.address, "session": session.id}

    def _adopt(self, sender: str, body: AdoptBody) -> dict:
        session = self.launcher.adopt(body.type, body.key, body.task, parent=sender, repo=body.repo)
        self.bus.record(sender, BUS, "adopt", body.model_dump())
        return {"adopted": session.address}

    def _stop(self, sender: str, body: StopBody) -> dict:
        self.launcher.stop(body.to)
        self.bus.record(sender, BUS, "stop", body.model_dump())
        return {"stopping": body.to}

    def _resume(self, sender: str, body: ResumeBody) -> dict:
        self.lanes.known(body.to)
        if self.bus.live_at(body.to):
            raise Refused(f"{body.to} already has an agent running")
        self.lanes.bring_up(body.to)
        self.bus.record(sender, BUS, "resume", body.model_dump())
        return {"resuming": body.to}

    def _status(self, sender: str, body: StatusBody) -> dict:
        me = self.bus.live_at(sender)
        if not me:
            raise Refused(f"{sender} has no agent running")
        self.bus.update_session(me.id, status=body.text, status_at=now())
        self.bus.record(sender, BUS, "status", body.model_dump())
        return {"status": body.text}

    def _read(self, sender: str, body: ReadBody) -> dict:
        pending = self.bus.pending(sender)
        self.bus.deliver(sender, [m.id for m in pending], now())
        self.waker.read(sender)
        out = {"messages": [{"id": m.id, "from": m.sender, "type": m.type, "body": m.body, "at": m.at} for m in pending if m.type != CATALOG]}
        if any(m.type == CATALOG for m in pending):
            out["catalog"] = self.catalogs.current().render()
        return out

    # Issues

    @staticmethod
    def _issue(issue: Issue) -> dict:
        return issue.model_dump(mode="json") | {"issue": issue.address}

    def _issue_open(self, sender: str, body: IssueOpenBody) -> dict:
        return self._issue(self.issues.open(sender, body.slug, body.title, body.description, body.repo, body.holder))

    def _issue_assign(self, sender: str, body: IssueAssignBody) -> dict:
        return self._issue(self.issues.assign(sender, body.issue, body.to))

    def _issue_take(self, sender: str, body: IssueTakeBody) -> dict:
        return self._issue(self.issues.take(sender, body.issue))

    def _issue_move(self, sender: str, body: IssueMoveBody) -> dict:
        return self._issue(self.issues.move(sender, body.issue, body.to))

    def _issue_ask(self, sender: str, body: IssueAskBody) -> dict:
        return self._issue(self.issues.ask(sender, body.issue, body.reason))

    def _issue_hand_over(self, sender: str, body: IssueHandOverBody) -> dict:
        return self._issue(self.issues.hand_over(sender, body.issue))

    def _issue_keep(self, sender: str, body: IssueKeepBody) -> dict:
        return self._issue(self.issues.keep(sender, body.issue, body.reason))

    def _issue_release(self, sender: str, body: IssueReleaseBody) -> dict:
        return self._issue(self.issues.release(sender, body.issue))

    def _issue_comment(self, sender: str, body: IssueCommentBody) -> dict:
        return self._issue(self.issues.comment(sender, body.issue, body.text))

    def _issue_close(self, sender: str, body: IssueCloseBody) -> dict:
        return self._issue(self.issues.close(sender, body.issue, body.note))

    def _issues(self, sender: str, body: IssuesBody) -> dict:
        return {"issues": [self._issue(i) for i in self.issues.find(body.repo, body.state, body.holder)]}
