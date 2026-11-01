"""The server's properties as one typed model: each a title, what it does, its type, and its default. Sean changes them from the Web Page."""

from pathlib import Path
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator


class Invalid(ValueError):
    pass


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid", validate_assignment=True)

    development_root: Annotated[str, Field(min_length=1, title="Development folder", description=(
        "Agents start in the git clones under its repos folder, one per org/repo, as the git-workflow skill lays them out."))] = "~/Development"
    remote_control_for_sean: Annotated[bool, Field(title="Remote Control for my agents", description=(
        "Agents you start from this page run with Remote Control, so you can answer them from the Claude app."))] = True
    wake_retry_seconds: Annotated[int, Field(ge=5, le=3600, title="Wake-Up retry (seconds)", description=(
        "How long to wait before typing a Wake-Up again into a Session that has not read its Messages."))] = 60

    @field_validator("development_root")
    @classmethod
    def has_repos(cls, value: str) -> str:
        if not (Path(value).expanduser() / "repos").is_dir():
            raise ValueError(f"no repos folder in {value}")
        return value

    @property
    def development_path(self) -> Path:
        return Path(self.development_root).expanduser()


def load(stored: dict) -> Settings:
    """The stored settings over the defaults; a stored value that no longer fits (an old name, a folder gone) is dropped."""
    settings = Settings.model_construct()
    for name, value in stored.items():
        if name in Settings.model_fields:
            try:
                setattr(settings, name, value)
            except ValidationError:
                pass
    return settings


def changed(current: Settings, changes: dict) -> Settings:
    try:
        return Settings.model_validate({**current.model_dump(), **changes})
    except ValidationError as e:
        raise Invalid("; ".join(f"{label(err['loc'])}: {err['msg'].removeprefix('Value error, ')}" for err in e.errors())) from e


def label(loc: tuple) -> str:
    info = Settings.model_fields.get(str(loc[0])) if loc else None
    return info.title if info else str(loc[0]) if loc else "Settings"


def describe(settings: Settings) -> list[dict]:
    kinds = {bool: "boolean", int: "integer", str: "string"}
    return [{"name": name, "label": info.title, "description": info.description, "type": kinds[info.annotation],
             "default": info.default, "value": getattr(settings, name)} for name, info in Settings.model_fields.items()]
