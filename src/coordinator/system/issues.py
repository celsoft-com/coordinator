"""The issue tracker: issues named org/repo#slug, opened by anyone in any repo, held by at most one lane of their own repo,
handed between lanes only by their holder's agreement or once their holder has no live agent, and ended only by a close."""

from coordinator.bus import Bus, Unknown
from coordinator.model import SEAN, Issue, IssueMove, IssueState, Note, Request, issue_address, now, parse_address, parse_issue
from coordinator.system.catalog import Catalogs
from coordinator.system.errors import Refused


class Issues:
    def __init__(self, bus: Bus, catalogs: Catalogs):
        self.bus, self.catalogs = bus, catalogs

    def open(self, actor: str, slug: str, title: str, description: str, repo: str | None, holder: str | None = None) -> Issue:
        repo = repo or (parse_address(actor)[0] if actor != SEAN else None)
        if not repo:
            raise Refused("name the repo the issue is for, as org/repo")
        if repo not in self.catalogs.repo_list():
            raise Refused(f"no repo {repo}")
        issue = Issue(repo=repo, slug=slug, title=title, description=description, opened_by=actor,
                      holder=self._lane_of_repo(holder, issue_address(repo, slug)) if holder else None)
        if not self.bus.add_issue(issue):
            raise Refused(f"{issue.address} already exists; choose another slug")
        return issue

    def take(self, actor: str, address: str | None = None) -> Issue:
        """Hold the issue named, or with none named, the first free open issue in the order of the actor's repo."""
        if address:
            return self.assign(actor, address, actor)
        repo = parse_address(actor)[0] if actor != SEAN else None
        if not repo:
            raise Refused("name the issue to take")
        for issue in self.find(repo, IssueState.OPEN):
            if not issue.holder or not self.bus.live_at(issue.holder):
                try:
                    return self.assign(actor, issue.address, actor)
                except Refused:
                    continue
        raise Refused(f"no open issue in {repo} is free to take")

    def move(self, actor: str, address: str, to: IssueMove) -> Issue:
        """Move an open issue to the top of its repo's order, or one place up or down; the first is the next one taken."""
        issue = self._get(address)
        self._open(issue)

        def move(order: list[str]) -> list[str]:
            if address not in order:
                raise Refused(f"{address} is closed")
            at = order.index(address)
            order.pop(at)
            order.insert({IssueMove.TOP: 0, IssueMove.UP: max(at - 1, 0), IssueMove.DOWN: at + 1}[to], address)
            return order
        self.bus.reorder_issues(issue.repo, move)
        return self._get(address)

    def assign(self, actor: str, address: str, to: str) -> Issue:
        """Anyone gives an issue to a lane of its repo, while it is free: no holder, or one with no live agent."""
        lane = self._lane_of_repo(to, address)

        def take(issue: Issue) -> None:
            self._open(issue)
            if issue.holder and issue.holder != lane and self.bus.live_at(issue.holder):
                raise Refused(f"{issue.address} is held by {issue.holder}, which has an agent running; ask it to hand the issue over")
            issue.holder, issue.request = lane, None
        return self._change(address, take)

    def ask(self, actor: str, address: str, reason: str) -> Issue:
        lane = self._lane_of_repo(actor, address)

        def ask(issue: Issue) -> None:
            self._open(issue)
            if not issue.holder or not self.bus.live_at(issue.holder):
                raise Refused(f"{issue.address} has no live holder; take it instead")
            if issue.holder == lane:
                raise Refused(f"{lane} already holds {issue.address}")
            issue.request = Request(by=lane, reason=reason)
        issue = self._change(address, ask)
        self._tell(actor, issue.holder, issue, "asked", reason)
        return issue

    def hand_over(self, actor: str, address: str) -> Issue:
        asked: list[str] = []

        def hand(issue: Issue) -> None:
            self._holder_with_request(actor, issue)
            asked.append(issue.request.by)
            issue.holder, issue.request = issue.request.by, None
        issue = self._change(address, hand)
        self._tell(actor, asked[0], issue, "handed over", "")
        return issue

    def keep(self, actor: str, address: str, reason: str) -> Issue:
        asked: list[str] = []

        def keep(issue: Issue) -> None:
            self._holder_with_request(actor, issue)
            asked.append(issue.request.by)
            issue.request = None
        issue = self._change(address, keep)
        self._tell(actor, asked[0], issue, "kept", reason)
        return issue

    def release(self, actor: str, address: str) -> Issue:
        def release(issue: Issue) -> None:
            if issue.holder != actor:
                raise Refused(f"{actor} does not hold {issue.address}")
            issue.holder, issue.request = None, None
        return self._change(address, release)

    def comment(self, actor: str, address: str, text: str) -> Issue:
        issue = self._change(address, lambda i: i.comments.append(Note(by=actor, text=text)))
        if issue.holder and issue.holder != actor:
            self._tell(actor, issue.holder, issue, "commented", text)
        return issue

    def close(self, actor: str, address: str, note: str) -> Issue:
        held: list[str | None] = []

        def close(issue: Issue) -> None:
            self._open(issue)
            held.append(issue.holder)
            issue.state, issue.holder, issue.request = IssueState.CLOSED, None, None
            issue.closed_by, issue.closed_at, issue.closing_note = actor, now(), note
        issue = self._change(address, close)
        if held[0] and held[0] != actor:
            self._tell(actor, held[0], issue, "closed", note)
        return issue

    def find(self, repo: str | None = None, state: IssueState | None = None, holder: str | None = None) -> list[Issue]:
        return sorted((i for i in self.bus.issues() if (not repo or i.repo == repo) and (not state or i.state == state)
                       and (not holder or i.holder == holder)), key=lambda i: i.order)

    def exists(self, address: str) -> None:
        self._get(address)

    def _get(self, address: str) -> Issue:
        issue = self.bus.issue(address)
        if not issue:
            raise Refused(f"no issue {address}")
        return issue

    # Rules shared by the changes

    def _change(self, address: str, change) -> Issue:
        try:
            return self.bus.change_issue(address, change)
        except Unknown as e:
            raise Refused(str(e)) from e

    @staticmethod
    def _open(issue: Issue) -> None:
        if issue.state != IssueState.OPEN:
            raise Refused(f"{issue.address} is closed")

    @staticmethod
    def _lane_of_repo(lane: str, address: str) -> str:
        """Only a lane of the issue's own repo may hold it: a lane of another repo is no place its work can happen."""
        if lane == SEAN:
            raise Refused("an issue is held by a lane, and sean is not one; give it to a lane of its repo")
        if parse_address(lane)[0] != parse_issue(address)[0]:
            raise Refused(f"{lane} works in another repo; only a lane of {parse_issue(address)[0]} may hold {address}")
        return lane

    @staticmethod
    def _holder_with_request(actor: str, issue: Issue) -> None:
        if issue.holder != actor:
            raise Refused(f"{actor} does not hold {issue.address}")
        if not issue.request:
            raise Refused(f"no one has asked for {issue.address}")

    def _tell(self, actor: str, to: str, issue: Issue, event: str, text: str) -> None:
        self.bus.record(actor, to, "issue", {"issue": issue_address(issue.repo, issue.slug), "event": event, "text": text})
