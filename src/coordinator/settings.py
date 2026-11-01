"""The server's properties: each a name, what it does, its type, and its default; Sean changes them from the Web Page."""

from dataclasses import dataclass
from pathlib import Path


class Invalid(ValueError):
    pass


@dataclass(frozen=True)
class Setting:
    name: str
    label: str
    description: str
    kind: type
    default: object

    def check(self, value):
        if self.kind is int and (isinstance(value, bool) or not isinstance(value, int)):
            raise Invalid(f"{self.label} must be a whole number")
        if not isinstance(value, self.kind):
            raise Invalid(f"{self.label} must be {'on or off' if self.kind is bool else 'text'}")
        if self.name == "default_folder" and not Path(value).expanduser().is_dir():
            raise Invalid(f"{self.label}: no folder {value}")
        if self.name == "wake_retry_seconds" and not 5 <= value <= 3600:
            raise Invalid(f"{self.label} must be between 5 and 3600")
        return value

    def describe(self, value) -> dict:
        kinds = {bool: "boolean", int: "integer", str: "string"}
        return {"name": self.name, "label": self.label, "description": self.description, "type": kinds[self.kind],
                "default": self.default, "value": value}


SETTINGS = {s.name: s for s in (
    Setting("default_folder", "Default folder", "Where a new agent starts when no folder is given and its starter has none.",
            str, str(Path.home())),
    Setting("remote_control_for_sean", "Remote Control for my agents",
            "Agents you start from this page run with Remote Control, so you can answer them from the Claude app.", bool, True),
    Setting("wake_retry_seconds", "Wake-Up retry (seconds)",
            "How long to wait before typing a Wake-Up again into a Session that has not read its Messages.", int, 60),
)}


def merged(stored: dict) -> dict:
    return {name: stored.get(name, s.default) for name, s in SETTINGS.items()}


def validate(changes: dict) -> dict:
    unknown = set(changes) - set(SETTINGS)
    if unknown:
        raise Invalid(f"unknown settings: {', '.join(sorted(unknown))}")
    return {name: SETTINGS[name].check(value) for name, value in changes.items()}


def describe(stored: dict) -> list[dict]:
    values = merged(stored)
    return [s.describe(values[name]) for name, s in SETTINGS.items()]
