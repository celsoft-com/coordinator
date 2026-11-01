"""Message Types: each a name, when to use it, and the schema its body must match."""

from dataclasses import dataclass, field


class Invalid(ValueError):
    pass


@dataclass(frozen=True)
class MessageType:
    name: str
    description: str
    properties: dict = field(default_factory=dict)
    required: tuple = ()

    def schema(self) -> dict:
        return {"type": "object", "properties": self.properties, "required": list(self.required), "additionalProperties": False}

    def catalog(self) -> dict:
        return {"name": self.name, "description": self.description, "body": self.schema()}


def _s(description: str) -> dict:
    return {"type": "string", "description": description}


TYPES = {t.name: t for t in (
    MessageType("message", "Send a message to any Session, by its name. Use it to ask, answer, report, or hand off work.",
                {"to": _s("the Session's name, or sean"), "text": _s("the message")}, ("to", "text")),
    MessageType("start", "Start an agent of one of the Agent Types in the catalog with a task. The reply names the new agent; "
                         "it reports back to you by message.",
                {"type": _s("an Agent Type's name"), "task": _s("everything the agent needs to do its work"),
                 "cwd": _s("an absolute folder to start it in; default is your own")}, ("type", "task")),
    MessageType("stop", "End an agent's Session when its work is done or it is no longer needed.", {"to": _s("the agent's name")}, ("to",)),
    MessageType("status", "Say in a few words what you are doing now; it is shown on Sean's Web Page.", {"text": _s("the status")}, ("text",)),
    MessageType("read", "Read your unread Messages, and the catalog if it changed. Use it whenever the bus tells you Messages are "
                        "waiting, and between steps of long work."),
)}

PYTYPES = {"string": str, "boolean": bool, "integer": int, "object": dict, "array": list}


def validate(type_name: str, body) -> MessageType:
    kind = TYPES.get(type_name)
    if not kind:
        raise Invalid(f"unknown message type {type_name!r}; known: {', '.join(TYPES)}")
    if not isinstance(body, dict):
        raise Invalid("body must be an object")
    extra = set(body) - set(kind.properties)
    if extra:
        raise Invalid(f"{type_name}: unknown fields {', '.join(sorted(extra))}")
    missing = [name for name in kind.required if body.get(name) in (None, "")]
    if missing:
        raise Invalid(f"{type_name}: missing {', '.join(missing)}")
    for name, value in body.items():
        want = kind.properties[name]["type"]
        if not isinstance(value, PYTYPES[want]) or (want == "integer" and isinstance(value, bool)):
            raise Invalid(f"{type_name}: {name} must be a {want}")
    return kind
