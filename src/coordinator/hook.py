import json
import os
import sys

from coordinator import decisions, heartbeat
from coordinator.effort import ROOT, Effort

MONITOR = "with the Monitor tool, timeout_ms 1800000"


def watchers(role: str, slug: str | None) -> list[tuple[str, str]]:
    if role == "coordinator":
        return [(f"watch-{slug}", "mise run coord -- watch")]
    return [("overwatch", "mise run coord -- overwatch"), ("web-follow", "mise run coord -- web follow")]


def stopped_watchers(role: str, slug: str | None) -> str | None:
    missing = [command for name, command in watchers(role, slug) if not heartbeat.alive(name)]
    if not missing:
        return None
    return "Your watchers are not running, so no events reach you. Start each now " + MONITOR + ": " + "; ".join(f"`{c}`" for c in missing) + "."


def stop(role: str, slug: str | None, event: dict) -> dict | None:
    reasons = [decisions.unresolved(Effort(slug))] if role == "coordinator" else []
    # A watcher started in this turn has not beaten yet, so remind only once per stop.
    if not event.get("stop_hook_active"):
        reasons.append(stopped_watchers(role, slug))
    reasons = [r for r in reasons if r]
    return {"decision": "block", "reason": "Before ending the turn: " + " ".join(reasons)} if reasons else None


def main() -> None:
    event = json.load(sys.stdin)
    path = ROOT / "tmp" / "hooks" / f"{event.get('session_id', 'none')}.role"
    role = path.read_text().strip() if path.exists() else "dev"
    slug = os.environ.get("COORD_EFFORT")
    if role == "coordinator" and not slug or role not in ("coordinator", "overwatch"):
        return
    if event.get("hook_event_name") == "PostToolUse":
        result = decisions.post_tool(Effort(slug), event) if role == "coordinator" else None
    else:
        result = stop(role, slug, event)
    if result:
        print(json.dumps(result))


if __name__ == "__main__":
    main()
