"""Message Types: each a name, when to use it, and its body as a typed model, which is also the schema the catalog shows."""

from dataclasses import dataclass
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, ValidationError

from coordinator.model import SEAN, Address, IssueAddress, IssueMove, IssueState, Key, Slug, address_ok


def recipient_ok(value: str) -> str:
    return value if value == SEAN else address_ok(value)


Recipient = Annotated[str, AfterValidator(recipient_ok)]


class Invalid(ValueError):
    pass


def text(description: str):
    return Annotated[str, Field(min_length=1, description=description)]


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class SendBody(Body):
    to: Annotated[Recipient, Field(description="a lane address, org/repo@lane, or sean")]
    text: text("the message")
    about: text("the issue it concerns, org/repo#slug") | None = None


class StartBody(Body):
    type: text("an Agent Type's name")
    key: Annotated[Key, Field(description="a short label for it, a valid git branch name (it names its tab and branch); slashes group keys, as in web/login")]
    task: text("everything the agent needs to do its work")
    repo: text("the repo to start it in, as org/repo from the catalog's repos; default is your own") | None = None


class StopBody(Body):
    to: Annotated[Address, Field(description="the lane address of the agent to stop")]


class ResumeBody(Body):
    to: Annotated[Address, Field(description="the lane address to bring back up")]


class AdoptBody(Body):
    type: text("the Agent Type that works the lane once it is brought up")
    key: Annotated[Key, Field(description="the lane: the branch the worktree has checked out")]
    repo: text("the repo, as org/repo from the catalog's repos")
    task: text("what the lane is for, given to its agent when it is brought up")


def issue_field(description: str = "the issue, org/repo#slug"):
    return Annotated[IssueAddress, Field(description=description)]


class IssueOpenBody(Body):
    slug: Annotated[Slug, Field(description="a short name unique in its repo, such as fix-login")]
    title: text("what it is, in a line")
    description: str = Field("", description="the details")
    repo: text("the repo it is for, org/repo; default is your own") | None = None
    holder: Annotated[Address | None, Field(description="a lane of that repo to hold it at once: your own, to come back to later, "
                                                        "or one you work with")] = None


class IssueBody(Body):
    issue: issue_field()


class IssueAssignBody(Body):
    issue: issue_field()
    to: Annotated[Address, Field(description="the lane of the issue's repo to hold it")]


class IssueAskBody(Body):
    issue: issue_field()
    reason: text("why you need it")


class IssueKeepBody(Body):
    issue: issue_field()
    reason: text("why you are keeping it")


class IssueCommentBody(Body):
    issue: issue_field()
    text: text("the comment")


class IssueCloseBody(Body):
    issue: issue_field()
    note: text("what was done, or why it is closed")


class IssuesBody(Body):
    repo: text("only this repo, org/repo") | None = None
    state: IssueState | None = None
    holder: Annotated[Address | None, Field(description="only issues this lane address holds")] = None


class IssueTakeBody(Body):
    issue: issue_field("the issue, org/repo#slug; leave it out to take the first free open issue in your repo's order") | None = None


class IssueMoveBody(Body):
    issue: issue_field()
    to: Annotated[IssueMove, Field(description="top, up, or down in its repo's order of open issues")]


class IssueHandOverBody(IssueBody):
    pass


class IssueReleaseBody(IssueBody):
    pass


class StatusBody(Body):
    text: text("the status")


class ReadBody(Body):
    pass


@dataclass(frozen=True)
class MessageType:
    name: str
    description: str
    body: type[Body]

    def schema(self) -> dict:
        return self.body.model_json_schema()

    def fields(self) -> list[tuple[str, bool]]:
        """Each body field and whether it is required."""
        return [(name, info.is_required()) for name, info in self.body.model_fields.items()]

    def catalog(self) -> dict:
        return {"name": self.name, "description": self.description, "body": self.schema()}


TYPES = {t.name: t for t in (
    MessageType("message", "Send a message to a lane, by its lane address, or to sean. Use it to ask, answer, report, or hand off work; "
                           "name the issue it concerns in about. A message to a lane with no agent running is held, and the bus brings "
                           "the lane back up.", SendBody),
    MessageType("start", "Start an agent of one of the Agent Types in the catalog with a task and a short key. The reply gives "
                         "its id; it reports back to you by message. A key may repeat, but not twice in one repo.", StartBody),
    MessageType("stop", "End an agent's Session when its work is done or it is no longer needed.", StopBody),
    MessageType("resume", "Bring a lane whose agent ended back up, in its own worktree, resuming its conversation where it can.", ResumeBody),
    MessageType("adopt", "Make a worktree that already exists at its lane's place a lane the bus knows, with no agent running; "
                         "a message to it later brings it up with a fresh agent there.", AdoptBody),
    MessageType("status", "Say in a few words what you are doing now; it is shown on Sean's Web Page.", StatusBody),
    MessageType("issue_open", "Open an issue in any repo (your own by default); its slug must be new in that repo. Set holder to give it "
                              "to a lane of that repo at once: your own, as a note of work to come back to, or one you work with.", IssueOpenBody),
    MessageType("issue_assign", "Give an issue to a lane of its repo, while no lane holds it or its holder has no agent running.", IssueAssignBody),
    MessageType("issue_take", "Hold an issue of your own repo, while no lane holds it or its holder has no agent running; name none "
                              "to take the first free one in your repo's order.", IssueTakeBody),
    MessageType("issue_move", "Move an open issue to the top of its repo's order, or one place up or down; the first free one is the "
                              "next taken.", IssueMoveBody),
    MessageType("issue_ask", "Ask the lane holding an issue of your own repo, whose agent is running, to hand it to you.", IssueAskBody),
    MessageType("issue_hand_over", "Hand an issue you hold to the lane that asked for it.", IssueHandOverBody),
    MessageType("issue_keep", "Keep an issue you hold that a lane asked for, saying why.", IssueKeepBody),
    MessageType("issue_release", "Stop holding an issue, leaving it open for any lane of its repo to take.", IssueReleaseBody),
    MessageType("issue_comment", "Add a comment to an issue.", IssueCommentBody),
    MessageType("issue_close", "Close an issue, saying what was done; only an explicit close ends an issue.", IssueCloseBody),
    MessageType("issues", "List issues, by repo, state, or holding lane, in each repo's order.", IssuesBody),
    MessageType("read", "Read your unread Messages, and the catalog if it changed. Use it whenever the bus tells you Messages are "
                        "waiting, and between steps of long work.", ReadBody),
)}


def parse(type_name: str, body) -> Body:
    kind = TYPES.get(type_name)
    if not kind:
        raise Invalid(f"unknown message type {type_name!r}; known: {', '.join(TYPES)}")
    try:
        return kind.body.model_validate(body)
    except ValidationError as e:
        raise Invalid(f"{type_name}: " + "; ".join(f"{'.'.join(map(str, err['loc'])) or 'body'}: {err['msg']}"
                                                   for err in e.errors())) from e


@dataclass(frozen=True)
class Catalog:
    """What a wired Session can use: Agent Types, Message Types, the Sessions on the bus, and the repos to start in."""
    agents: list[dict]
    sessions: list[str]  # lane addresses with an agent running
    repos: list[str]

    def render(self, changed: bool = True) -> str:
        lines = [("The bus catalog changed. " if changed else "The bus catalog. ") + "Agent Types you can start with a start message:"]
        lines += [f"- {a['name']}: {a['description']}" for a in self.agents] or ["- (none)"]
        lines.append("Message Types you can send with the send tool (type, then body fields):")
        for t in TYPES.values():
            fields = ", ".join(f"{name}{'' if required else '?'}" for name, required in t.fields())
            lines.append(f"- {t.name} ({fields}): {t.description}")
        lines.append("Lanes with an agent running now: " + (", ".join(self.sessions) or "none") + ".")
        lines.append("Repos an agent can start in: " + (", ".join(self.repos) or "none") + ".")
        return "\n".join(lines)
