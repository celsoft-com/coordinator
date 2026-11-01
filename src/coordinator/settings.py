"""The server's properties as one JSON Schema: each a title, what it does, its type, and its default; Sean changes them from the Web Page."""

from pathlib import Path

from jsonschema import Draft202012Validator

SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "development_root": {"type": "string", "minLength": 1, "title": "Development folder", "default": "~/Development",
                             "description": "Agents start in the git clones under its repos folder, one per org/repo, as the git-workflow skill lays them out."},
        "remote_control_for_sean": {"type": "boolean", "title": "Remote Control for my agents", "default": True,
                                    "description": "Agents you start from this page run with Remote Control, so you can answer them from the Claude app."},
        "wake_retry_seconds": {"type": "integer", "minimum": 5, "maximum": 3600, "title": "Wake-Up retry (seconds)", "default": 60,
                               "description": "How long to wait before typing a Wake-Up again into a Session that has not read its Messages."},
    },
}
PROPERTIES = SCHEMA["properties"]
VALIDATOR = Draft202012Validator(SCHEMA)


class Invalid(ValueError):
    pass


def merged(stored: dict) -> dict:
    return {name: stored.get(name, p["default"]) for name, p in PROPERTIES.items()}


def validate(changes: dict) -> dict:
    errors = list(VALIDATOR.iter_errors(changes))
    if errors:
        raise Invalid("; ".join(f"{PROPERTIES.get(e.path[0], {}).get('title', e.path[0])}: {e.message}" if e.path else e.message
                                for e in errors))
    folder = changes.get("development_root")
    if folder and not (Path(folder).expanduser() / "repos").is_dir():
        raise Invalid(f"Development folder: no repos folder in {folder}")
    return changes


def describe(stored: dict) -> list[dict]:
    values = merged(stored)
    return [{"name": name, "label": p["title"], "description": p["description"], "type": p["type"], "default": p["default"],
             "value": values[name]} for name, p in PROPERTIES.items()]
