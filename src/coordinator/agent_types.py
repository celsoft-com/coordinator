"""Agent Types: each defined by one file, agents/<name>.md, with TOML front matter between +++ lines and the text the agent is given."""

import tomllib
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from coordinator import paths

FENCE = "+++"
PermissionMode = Literal["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"]
Effort = Literal["low", "medium", "high", "xhigh", "max"]


class BadType(ValueError):
    pass


class AgentType(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    name: str
    description: str = Field(min_length=1)
    prompt: str = ""
    model: str | None = None
    permission_mode: PermissionMode | None = None
    effort: Effort | None = None
    settings: dict[str, Any] = Field(default_factory=dict)
    mcp: dict[str, dict[str, Any]] = Field(default_factory=dict)
    files: tuple[str, ...] = ()
    remote_control: bool = False
    sandbox: bool = False

    def catalog(self) -> dict:
        return {"name": self.name, "description": self.description}


def parse(name: str, text: str) -> AgentType:
    if not text.startswith(FENCE + "\n"):
        raise BadType(f"{name}: an Agent Type starts with {FENCE} front matter")
    head, sep, body = ("\n" + text[len(FENCE) + 1:]).partition("\n" + FENCE + "\n")
    if not sep:
        raise BadType(f"{name}: front matter has no closing {FENCE}")
    data = tomllib.loads(head)
    for reserved in ("name", "prompt"):
        if reserved in data:
            raise BadType(f"{name}: {reserved} comes from the file, not the front matter")
    try:
        return AgentType(name=name, prompt=body.strip(), **data)
    except ValidationError as e:
        raise BadType(f"{name}: " + "; ".join(f"{'.'.join(map(str, err['loc']))}: {err['msg']}" for err in e.errors())) from e


def load(folder: Path = paths.AGENTS) -> dict[str, AgentType]:
    return {p.stem: parse(p.stem, p.read_text()) for p in sorted(folder.glob("*.md"))}
