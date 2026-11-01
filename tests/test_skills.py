import json
import re
from pathlib import Path

import pytest

from coordinator.effort import ROOT

SKILLS = sorted(p for p in (ROOT / "harness/skills").iterdir() if p.is_dir())
INDICATORS = tuple("-?:,[]{}#&*!|>'\"%@`")
KEY = re.compile(r"^( *)([A-Za-z_][A-Za-z0-9_-]*):(?: (.*))?$")


def scalar_problem(value: str) -> str | None:
    # What a strict YAML reader rejects in the scalars these files use; Claude Code is lenient, other agents skip the skill.
    if value.startswith('"'):
        try:
            json.loads(value)
        except ValueError:
            return "double-quoted value is not one well-formed string"
        return None
    if value.startswith("'"):
        return None if re.fullmatch(r"'(?:[^']|'')*'", value) else "single-quoted value is not one well-formed string"
    if value.startswith(INDICATORS):
        return "plain value starts with a YAML indicator"
    if ": " in value or " #" in value or value.endswith(":"):
        return "plain value holds ': ' or ' #'; quote it"
    return None


def frontmatter(path: Path) -> dict[str, str]:
    text = path.read_text()
    assert text.startswith("---\n"), f"{path}: no frontmatter"
    block, sep, _ = text[4:].partition("\n---\n")
    assert sep, f"{path}: frontmatter never closes"
    top = {}
    for line in block.splitlines():
        m = KEY.match(line)
        assert m, f"{path}: not a 'key: value' line: {line!r}"
        indent, key, value = m.groups()
        if value:
            assert not (problem := scalar_problem(value)), f"{path}: {key}: {problem}"
        if not indent:
            top[key] = value or ""
    return top


@pytest.mark.parametrize("skill", SKILLS, ids=lambda p: p.name)
def test_every_skill_frontmatter_is_strict_and_named_for_its_directory(skill):
    meta = frontmatter(skill / "SKILL.md")
    assert meta.get("name") == skill.name
    assert meta.get("description")


@pytest.mark.parametrize("value", ['Owns every decision: the entry point', "- a list", "x #comment", '"unclosed', "'it's'"])
def test_the_check_rejects_what_strict_readers_skip(value):
    assert scalar_problem(value)


@pytest.mark.parametrize("value", ['"Owns every decision: the entry point"', "plain words, fine", "'it''s'", "2026-10-31"])
def test_the_check_accepts_valid_values(value):
    assert scalar_problem(value) is None


def test_the_codebase_design_skill_is_always_installed():
    # Sean's code design convention: every worker is told to follow this skill, so it must always be installed.
    import tomllib
    items = {i["name"]: i for i in tomllib.loads((ROOT / "install.toml").read_text())["item"]}
    item = items.get("skill-codebase-design")
    assert item and item["method"] == "symlink" and item["destination"] == "~/.claude/skills/codebase-design"
    assert (ROOT / item["source"] / "SKILL.md").exists()
