"""What the Web Page shows, computed from the bus alone: open Sessions as a tree under Sean's own, and every Message."""

from coordinator.bus import SEAN

SHOW_MESSAGES = 300


def text_of(m: dict) -> str:
    body = m["body"]
    if m["type"] == "message":
        return body.get("text", "")
    if m["type"] == "start":
        where = f" in {body['repo']}" if body.get("repo") else ""
        return f"start {body.get('type')} ({m.get('started', '?')}){where}: {body.get('task', '')}"
    if m["type"] == "stop":
        return f"stop {body.get('to')}"
    if m["type"] == "status":
        return body.get("text", "")
    return str(body)


def model(snapshot: dict, types: list[dict]) -> dict:
    sessions = snapshot["sessions"]
    # Only Sessions whose Herdr pane is still open are shown; an ended one stays on the bus, and in the Messages, as history.
    shown = {sid: s for sid, s in sessions.items() if not s.get("ended")}
    nodes = {sid: {"id": sid, "kind": s.get("kind"), "type": s.get("type"), "title": s.get("title"), "herdr": s.get("herdr"),
                   "task": s.get("task"), "status": s.get("status"), "status_at": s.get("status_at"), "started": s.get("started"),
                   "ended": s.get("ended"), "parent": s.get("parent"), "wired": s.get("kind") == "agent" or bool(s.get("wired")),
                   "pane": s.get("pane"), "repo": s.get("repo"), "children": []}
             for sid, s in shown.items()}
    roots = []
    for sid, node in sorted(nodes.items(), key=lambda kv: kv[1]["started"] or ""):
        parent = nodes.get(node["parent"]) if node["parent"] not in (None, SEAN) else None
        (parent["children"] if parent else roots).append(node)
    msgs = [{"id": m["id"], "at": m["at"], "from": m["from"], "to": m["to"], "type": m["type"], "text": text_of(m),
             "delivered": m.get("delivered")}
            for m in snapshot["messages"][-SHOW_MESSAGES:]]
    live = sorted(sid for sid, s in sessions.items() if not s.get("ended"))
    return {"roots": roots, "messages": msgs, "types": types, "live": live,
            "inbox": [m for m in msgs if m["to"] == SEAN]}
