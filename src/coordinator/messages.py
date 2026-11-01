"""Message Types: each a name, when to use it, and its body as a typed model, which is also the schema the catalog shows."""

from dataclasses import dataclass
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from coordinator.model import Key


class Invalid(ValueError):
    pass


def text(description: str):
    return Annotated[str, Field(min_length=1, description=description)]


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class SendBody(Body):
    to: text("the Session's id from the catalog, or sean")
    text: text("the message")


class StartBody(Body):
    type: text("an Agent Type's name")
    key: Annotated[Key, Field(description="a short label for it, a valid git branch name (it names its tab and branch); slashes group keys, as in web/login")]
    task: text("everything the agent needs to do its work")
    repo: text("the repo to start it in, as org/repo from the catalog's repos; default is your own") | None = None


class StopBody(Body):
    to: text("the agent's id")


class ResumeBody(Body):
    to: text("the ended agent's id")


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
    MessageType("message", "Send a message to any Session, by its id. Use it to ask, answer, report, or hand off work.", SendBody),
    MessageType("start", "Start an agent of one of the Agent Types in the catalog with a task and a short key. The reply gives "
                         "its id; it reports back to you by message. A key may repeat, but not twice in one repo.", StartBody),
    MessageType("stop", "End an agent's Session when its work is done or it is no longer needed.", StopBody),
    MessageType("resume", "Bring back an agent that ended, in its own worktree with its own conversation, to carry on its work.", ResumeBody),
    MessageType("status", "Say in a few words what you are doing now; it is shown on Sean's Web Page.", StatusBody),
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
    sessions: list[str]  # each "key in org/repo: id"
    repos: list[str]

    def render(self, changed: bool = True) -> str:
        lines = [("The bus catalog changed. " if changed else "The bus catalog. ") + "Agent Types you can start with a start message:"]
        lines += [f"- {a['name']}: {a['description']}" for a in self.agents] or ["- (none)"]
        lines.append("Message Types you can send with the send tool (type, then body fields):")
        for t in TYPES.values():
            fields = ", ".join(f"{name}{'' if required else '?'}" for name, required in t.fields())
            lines.append(f"- {t.name} ({fields}): {t.description}")
        lines.append("Sessions on the bus now (key in repo: id, which messages address):")
        lines += [f"- {s}" for s in self.sessions] or ["- (none)"]
        lines.append("Repos an agent can start in: " + (", ".join(self.repos) or "none") + ".")
        return "\n".join(lines)
