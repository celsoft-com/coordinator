import json
import os
import urllib.request

from coordinator.effort import Effort

URL = "https://openrouter.ai/api/v1/chat/completions"

SYSTEM = """You are the decision gate for a coordinator that leads several coding agents on behalf of a human, Sean.
An agent asked something. The coordinator drafted a reply. Decide whether the coordinator may send the draft on its own ("auto") or must escalate to Sean ("escalate").

Choose auto only when the marching orders, the policy, or Sean's precedents clearly support the draft.
Escalate when the request involves scope, product direction, architecture, money, credentials, anything visible outside the machine, or anything the precedents do not cover.
A category with few precedents or a low agreement rate means Sean has not yet shown the coordinator can be trusted there: lean toward escalate.
Confidence is your probability that Sean would send the draft unchanged."""

SCHEMA = {
    "type": "object",
    "properties": {
        "decision": {"type": "string", "enum": ["auto", "escalate"]},
        "confidence": {"type": "number", "minimum": 0, "maximum": 1},
        "category": {"type": "string", "description": "short kebab-case kind of decision, reused across requests"},
        "reason": {"type": "string"},
    },
    "required": ["decision", "confidence", "category", "reason"],
    "additionalProperties": False,
}


def context(effort: Effort, category: str | None) -> str:
    def text(name: str) -> str:
        path = effort.dir / name
        return path.read_text() if path.exists() else "(none)"

    precedents = effort.precedents()
    if category:
        precedents = [p for p in precedents if p["category"] == category] or precedents
    return "\n\n".join([
        "# Marching orders\n" + text("orders.md"),
        "# Policy\n" + text("policy.md"),
        "# Agreement with Sean by category\n" + json.dumps(effort.confidence(), indent=2),
        "# Recent precedents\n" + "\n".join(json.dumps(p) for p in precedents[-20:]),
    ])


def decide(effort: Effort, agent: str, request: str, draft: str, category: str | None) -> dict:
    settings = effort.settings
    user = "\n\n".join([
        context(effort, category),
        f"# Agent\n{agent}",
        f"# Suggested category\n{category or '(choose one)'}",
        f"# Agent request\n{request}",
        f"# Coordinator draft\n{draft}",
    ])
    body = {
        "model": settings["gate_model"],
        "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}],
        "response_format": {"type": "json_schema", "json_schema": {"name": "gate", "strict": True, "schema": SCHEMA}},
    }
    req = urllib.request.Request(
        URL,
        data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {os.environ['OPENROUTER_API_KEY']}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        reply = json.load(resp)
    verdict = json.loads(reply["choices"][0]["message"]["content"])
    verdict["served_by"] = reply.get("model")
    verdict["auto"] = verdict["decision"] == "auto" and verdict["confidence"] >= settings["threshold"]
    effort.log("gate", agent=agent, request=request, draft=draft, **verdict)
    return verdict
