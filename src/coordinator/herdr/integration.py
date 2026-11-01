"""Herdr's integration with Claude Code: the hooks Herdr installed so it can tell which Claude Session runs in each pane.

A Session the bus starts loads no user settings, so it would lose these; the launcher gives each agent the same hooks."""

import json
from pathlib import Path

CLAUDE_SETTINGS = Path.home() / ".claude" / "settings.json"
MARK = "herdr-agent-state"


def claude_hooks(settings: Path | None = None) -> dict[str, list[dict]]:
    """Every hook handler Herdr installed in Claude's user settings, by event, with its matcher, exactly as installed."""
    path = settings or CLAUDE_SETTINGS
    try:
        hooks = json.loads(path.read_text()).get("hooks", {})
    except (OSError, ValueError):
        return {}
    found: dict[str, list[dict]] = {}
    for event, groups in hooks.items():
        for group in groups:
            mine = [h for h in group.get("hooks", []) if MARK in h.get("command", "")]
            if mine:
                found.setdefault(event, []).append({**group, "hooks": mine})
    return found
