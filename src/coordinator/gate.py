import json

from coordinator import llm
from coordinator.effort import Effort

SYSTEM = """You are the decision gate for a coordinator that leads several coding agents on behalf of a human, Sean.
An agent asked something. The coordinator drafted a reply. Decide whether the coordinator may send the draft on its own ("auto") or must escalate to Sean ("escalate").

Sean wants only non-obvious decisions. Choose auto when the marching orders, the policy, or Sean's precedents clearly support the draft, or when the draft follows a recommendation that is clearly right on the facts given (the others would break something, lose data, or contradict the orders), so Sean would ask "why is this a question for me?".
Always escalate money, credentials, anything visible outside the machine, and anything that destroys data or cannot be undone.
Escalate scope, product direction, and architecture, and anything the precedents do not cover, whenever reasonable people could choose differently or the facts given do not settle it.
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
        "# Agreement with Sean by category\n" + json.dumps(effort.confidence()),
        "# Recent precedents\n" + "\n".join(json.dumps(p) for p in precedents[-20:]),
    ])


def decide(effort: Effort, agent: str, request: str, draft: str, category: str | None) -> dict:
    if not llm.available():
        return {"decision": "escalate", "confidence": 0, "category": category or "uncategorized", "reason": "no OpenRouter key: Jev gate offline", "auto": False}
    settings = effort.settings
    user = "\n\n".join([
        context(effort, category),
        f"# Agent\n{agent}",
        f"# Suggested category\n{category or '(choose one)'}",
        f"# Agent request\n{request}",
        f"# Coordinator draft\n{draft}",
    ])
    reply = llm.complete(settings["gate_model"], SYSTEM, user, SCHEMA)
    verdict = json.loads(reply["content"])
    verdict["auto"] = verdict["decision"] == "auto" and verdict["confidence"] >= settings["threshold"]
    effort.log("gate", agent=agent, request=request, draft=draft, served_by=reply["model"], **verdict)
    return verdict
