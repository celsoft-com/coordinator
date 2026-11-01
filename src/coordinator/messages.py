"""Message Types: each a name, when to use it, and the schema its body must match."""

from dataclasses import dataclass, field

from jsonschema import Draft202012Validator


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
    return {"type": "string", "minLength": 1, "description": description}


TYPES = {t.name: t for t in (
    MessageType("message", "Send a message to any Session, by its name. Use it to ask, answer, report, or hand off work.",
                {"to": _s("the Session's name, or sean"), "text": _s("the message")}, ("to", "text")),
    MessageType("start", "Start an agent of one of the Agent Types in the catalog with a task. The reply names the new agent; "
                         "it reports back to you by message.",
                {"type": _s("an Agent Type's name"), "task": _s("everything the agent needs to do its work"),
                 "repo": _s("the repo to start it in, as org/repo from the catalog's repos; default is your own")}, ("type", "task")),
    MessageType("stop", "End an agent's Session when its work is done or it is no longer needed.", {"to": _s("the agent's name")}, ("to",)),
    MessageType("status", "Say in a few words what you are doing now; it is shown on Sean's Web Page.", {"text": _s("the status")}, ("text",)),
    MessageType("read", "Read your unread Messages, and the catalog if it changed. Use it whenever the bus tells you Messages are "
                        "waiting, and between steps of long work."),
)}

def validate(type_name: str, body) -> MessageType:
    kind = TYPES.get(type_name)
    if not kind:
        raise Invalid(f"unknown message type {type_name!r}; known: {', '.join(TYPES)}")
    errors = sorted(Draft202012Validator(kind.schema()).iter_errors(body), key=lambda e: list(e.path))
    if errors:
        raise Invalid(f"{type_name}: " + "; ".join(e.message for e in errors))
    return kind


def render_catalog(catalog: dict, changed: bool = True) -> str:
    lines = [("The bus catalog changed. " if changed else "The bus catalog. ") + "Agent Types you can start with a start message:"]
    lines += [f"- {a['name']}: {a['description']}" for a in catalog["agents"]] or ["- (none)"]
    lines.append("Message Types you can send with the send tool (type, then body fields):")
    for t in catalog["messages"]:
        fields = ", ".join(f"{k}{'' if k in t['body']['required'] else '?'}" for k in t["body"]["properties"])
        lines.append(f"- {t['name']} ({fields}): {t['description']}")
    lines.append("Sessions on the bus now: " + (", ".join(catalog.get("sessions", [])) or "none") + ".")
    lines.append("Repos an agent can start in: " + (", ".join(catalog.get("repos", [])) or "none") + ".")
    return "\n".join(lines)
