import json
import os
import sys
import time

from coordinator import bus, decisions, heartbeat, reporting, server
from coordinator.effort import ROOT, Effort, now

HOOKS = ROOT / "tmp" / "hooks"
MONITOR = "with the Monitor tool, timeout_ms 1800000"
# Prompts the system types into a coordinator; anything else is Sean at the keyboard or in the app.
MACHINE = ("<task-notification>", "OW>COORD:", "WEB>COORD:", "OW>PLAN:")
SEAN_PRESENT_SECONDS = 300
PUSH_SECONDS = 120


def watchers(role: str, slug: str | None) -> list[tuple[str, str]]:
    # While Sean has paused work, nothing needs watching, so no session is told to start a watcher.
    if bus.read(["system", "paused"]):
        return []
    if role == "coordinator":
        return [(f"watch-{slug}", "mise run coord -- watch")]
    follow = [("web-follow", "mise run coord -- web follow")] if not server.status().down else []
    return [("overwatch", "mise run coord -- overwatch"), *follow]


def stopped_watchers(role: str, slug: str | None) -> str | None:
    missing = [command for name, command in watchers(role, slug) if not heartbeat.alive(name)]
    if not missing:
        return None
    return "Your Watchers are not running, so no events reach you. Start each now " + MONITOR + ": " + "; ".join(f"`{c}`" for c in missing) + "."


def server_down() -> str | None:
    now = server.status()
    if not now.down:
        return None
    where = f" in Herdr pane {now.pane}" if now.pane else ""
    return f"The web server is down, so no agent can start and the Web Page is dark. Start it again{where} now: `{server.RESTART}`."


def stop(role: str, slug: str | None, event: dict) -> dict | None:
    reasons = [decisions.unresolved(Effort(slug))] if role == "coordinator" else []
    # A watcher started in this turn has not beaten yet, and a report may need a turn to write, so remind only once per stop.
    if not event.get("stop_hook_active"):
        if role == "overwatch":
            reasons.append(server_down())
        if role != "maintainer":
            reasons.append(stopped_watchers(role, slug))
        if role == "coordinator":
            reasons.append(reporting.stale(Effort(slug)))
        if role == "maintainer":
            reasons += reporting.maintainer_reasons()
    reasons = [r for r in reasons if r]
    return {"decision": "block", "reason": "Before ending the turn: " + " ".join(reasons)} if reasons else None


def attention(session: str) -> dict:
    path = HOOKS / f"{session}.attention.json"
    return json.loads(path.read_text()) if path.exists() else {}


def mark(session: str, key: str) -> None:
    HOOKS.mkdir(parents=True, exist_ok=True)
    (HOOKS / f"{session}.attention.json").write_text(json.dumps({**attention(session), key: time.time()}))


def before_question(session: str) -> dict | None:
    # An open AskUserQuestion holds the coordinator, and every agent waiting on it, until Sean happens to look; make sure he was told.
    seen = attention(session)
    if time.time() - seen.get("sean", 0) < SEAN_PRESENT_SECONDS or time.time() - seen.get("pushed", 0) < PUSH_SECONDS:
        return None
    return {"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": (
        "Sean is not here and was not notified, so this question would hold you and the agent until he happens to look. "
        "Send a PushNotification of one line naming the agent and the question first, then ask again; the question becomes a Decision on the Web Page when you ask."
    )}}


def handle(role: str, slug: str | None, event: dict) -> dict | None:
    name, tool, session = event.get("hook_event_name"), event.get("tool_name"), event.get("session_id", "none")
    # The Throttle ranks work by when Sean last wrote to it, so a Planner's Sessions are marked as well.
    if role == "planner":
        if name == "UserPromptSubmit" and not event.get("prompt", "").lstrip().startswith(MACHINE):
            mark(session, "sean")
        return None
    if name == "Stop":
        return stop(role, slug, event)
    if role != "coordinator":
        return None
    if name == "UserPromptSubmit" and not event.get("prompt", "").lstrip().startswith(MACHINE):
        mark(session, "sean")
    elif name == "PostToolUse" and tool == "PushNotification":
        mark(session, "pushed")
    elif name in ("PostToolUse", "PostToolUseFailure") and tool == "AskUserQuestion":
        return decisions.post_tool(Effort(slug), event)
    elif name == "PreToolUse" and tool == "AskUserQuestion":
        return before_question(session) or decisions.pre_tool(Effort(slug), event)
    return None


def log(role: str, slug: str | None, event: dict, result: dict | None) -> None:
    out = (result or {}).get("hookSpecificOutput", {})
    entry = {
        "at": now(), "session": event.get("session_id"), "role": role, "effort": slug, "event": event.get("hook_event_name"),
        "tool": event.get("tool_name"), "stop_hook_active": event.get("stop_hook_active"),
        "answered": sorted(decisions.answered(Effort(slug).pending)) if role == "coordinator" else None,
        "result": (result or {}).get("decision") or out.get("permissionDecision") or ("context" if out.get("additionalContext") else None),
        "says": ((result or {}).get("reason") or out.get("permissionDecisionReason") or out.get("additionalContext") or "")[:300],
    }
    with (HOOKS / "hook.log").open("a") as f:
        f.write(json.dumps({k: v for k, v in entry.items() if v is not None}) + "\n")


def main() -> None:
    event = json.load(sys.stdin)
    path = HOOKS / f"{event.get('session_id', 'none')}.role"
    # The Maintainer works in a linked worktree, where the role hook gives no role, so its settings file names it.
    role = sys.argv[sys.argv.index("--role") + 1] if "--role" in sys.argv else path.read_text().strip() if path.exists() else "dev"
    saved = HOOKS / f"{event.get('session_id', 'none')}.effort"
    slug = os.environ.get("COORD_EFFORT") or (saved.read_text().strip() if saved.exists() else None)
    if role == "coordinator" and not slug or role not in ("coordinator", "overwatch", "planner", "maintainer"):
        return
    result = handle(role, slug, event)
    log(role, slug, event, result)
    if result:
        print(json.dumps(result))


if __name__ == "__main__":
    main()
