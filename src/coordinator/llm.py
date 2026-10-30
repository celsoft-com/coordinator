import json
import os
import urllib.error
import urllib.request

URL = "https://openrouter.ai/api/v1/chat/completions"
ROUTER = "typesafe/jev-router"

SUMMARY = """Condense a coding agent's latest message for its coordinator, who reads it on a tight token budget.
Output at most 4 short lines, no preamble. Keep verbatim: questions, decisions requested, errors, file paths, branch names, and numbers. Drop narration and pleasantries."""


def available() -> bool:
    return bool(os.environ.get("OPENROUTER_API_KEY"))


def complete(model: str, system: str, user: str, schema: dict | None = None) -> dict:
    body = {"model": model, "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}
    if schema:
        body["response_format"] = {"type": "json_schema", "json_schema": {"name": "out", "strict": True, "schema": schema}}
    req = urllib.request.Request(
        URL,
        data=json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {os.environ['OPENROUTER_API_KEY']}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        reply = json.load(resp)
    return {"content": reply["choices"][0]["message"]["content"], "model": reply.get("model")}


def condense(text: str, limit: int) -> str:
    if len(text) <= limit:
        return text
    if available():
        try:
            return complete(ROUTER, SUMMARY, text)["content"].strip()
        except (urllib.error.URLError, KeyError, TimeoutError):
            pass
    return "…" + text[-limit:]
