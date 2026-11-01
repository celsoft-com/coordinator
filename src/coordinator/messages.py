"""Every message between agents goes through the bus: this is the client side the commands use.

Herdr typing is kept only for Wake-Ups (wake.py), Dialogs (approve, choose, keys), and Session control (/exit); a
message to an agent is put in its Inbox, where the bus checks the sender talks to it, and the waker wakes it.
"""
from coordinator import agents, bus, herdr


def send(to: str, text: str, sean: bool = False, expect: float | None = None) -> dict:
    """A message from whoever runs this (its token says who) to an agent it talks to; the web server marks Sean's own.
    expect (seconds) says the sender waits for a reply, and an overdue one comes back to it as a Failure."""
    sent = bus.call("send", to=to, text=text, **({"sean": True} if sean else {}), **({"expect": expect} if expect else {}))
    return {"sent": sent["id"], "to": sent["to"]}


def brief(agent: str, text: str) -> dict:
    """An agent's brief, opening prompt, or Task from whoever started it, put in its Inbox."""
    told = bus.call("publish", type="brief", agent=agent, text=text)
    return {"briefed": agent, "sent": told["ids"]}


def answer(agent: str, pane: str | None, text: str) -> dict:
    """An answer to an agent: chosen in its question Dialog when one is open, else sent to its Inbox."""
    try:
        d = pane and agents.current_dialog(pane)
    except (agents.AgentError, herdr.HerdrError):
        d = None
    if d and d["kind"] == "question":
        return agents.choose(pane, text)
    if d:
        raise agents.AgentError(f"{agent} is blocked on a {d['kind']} Dialog; answer it with approve or choose first")
    return send(agent, text)


def received(result: dict | str) -> str:
    if isinstance(result, str):
        return result
    if "sent" in result:
        return "yes"
    if "queued" in result:
        return "queued"
    return "stuck" if result.get("after", {}).get("stuck") else "yes"
