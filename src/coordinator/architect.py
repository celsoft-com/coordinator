"""The Architect: the agent Sean talks to directly about how the system should work, owner of the Design Document.

It runs in the main checkout, on the Architect page's Roster (Effort.architect()), and may edit only the Design Document,
which it commits with `save`, so its edits never leave the live checkout dirty for a Landing. Every Architect is a fresh
Session started by `start`, never a resumed one, and the bus's architect Slot holds one at a time.
"""
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path

from coordinator import architect_queue, bus, ending, herdr
from coordinator.agents import AgentError
from coordinator.effort import ARCHITECT_AGENT, FINAL_STATES, ROOT, Effort

# Relative to the checkout: the one file the Architect may edit (the Guard's ARCHITECT_PATH says the same).
DESIGN = "DESIGN.md"


# How long the Architect's turn may run on after it asks to end before its Session is ended anyway.
TURN_SECONDS = 120


class SaveError(RuntimeError):
    pass


def start(task: str, remote_control: bool = True) -> dict:
    """The one way an Architect starts: a fresh Session in the main checkout, briefed with its brief and Task as one message.

    The Task is required (ValueError without one), so no start is ever a meeting by accident: a meeting is MEETING, given only
    by `convene`. remote_control False starts it with Remote Control off, as the Architect Queue does for every queue run, so
    Sean is never opened to for queue work, and its Launch Check keeps it off.

    It is never resumed, so the Design Document is all it knows. One already running is reported, not started again; the
    bus's architect Slot refuses a second start any other way (bus.Refused). Every pane the last one had, by the Roster or
    its bus record, is closed first once no agent runs in it, so the Architect never leaves a trail of empty tabs, however
    soon after a stop it starts and whatever the stop left on the Roster.
    """
    if not task.strip():
        raise ValueError("an Architect starts with its Task: queue work through the Architect Queue, or open a meeting with architect.meet")
    from coordinator import cli, setup
    effort = Effort.architect()
    old = effort.roster.get(ARCHITECT_AGENT)
    panes = list(dict.fromkeys(p for p in ((old or {}).get("pane_id"), (bus.call("agent.get", id=ARCHITECT_AGENT) or {}).get("pane")) if p))
    if running := next((p for p in panes if herdr.agent_by_pane(p)), None):
        return {"architect": "running", "pane": running, "remote_control": ARCHITECT_AGENT}
    for pane in panes:
        # No agent runs there, so it is the last Architect's shell, even one still settling after its exit (not yet a
        # bare shell), which is how a stop then a start two seconds later left a tab behind.
        try:
            herdr.call("pane", "close", pane)
        except herdr.HerdrError:
            pass
    if old:
        effort.discharge(ARCHITECT_AGENT)
    # An exit nobody asked for is still raised as a Failure; one reaped (by tell or checkin) is moved on so it can start again.
    setup.settle_gone(ARCHITECT_AGENT)
    if (bus.call("agent.get", id=ARCHITECT_AGENT) or {}).get("lifecycle") == "reaped":
        setup.end(ARCHITECT_AGENT, "exited", "reaped; the Architect starts fresh")
    started = cli.spawn(effort, ARCHITECT_AGENT, "architect", str(ROOT), task=task, remote_control=remote_control)
    return {"architect": "started", "pane": started["pane"], "session": started["session"], "remote_control": ARCHITECT_AGENT if remote_control else None}


def recall(root: Path = ROOT) -> str:
    """The Design Document as the Architect rereads it at every start, resume, and compaction."""
    path = root / DESIGN
    if not path.is_file():
        return f"There is no Design Document yet ({DESIGN} at the repo root); writing its first version is your work."
    return f"# The Design Document ({DESIGN}), reread at start; it is your only memory of the design\n\n{path.read_text().strip()}"


def git(root: Path, *args: str) -> str:
    proc = subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)
    if proc.returncode != 0:
        raise SaveError(f"git {' '.join(args)}: {proc.stderr.strip()}")
    return proc.stdout.strip()


def save(message: str) -> dict:
    """Commit the Design Document alone on main and push it, through the one committer (committer.py), so it waits for any
    Landing holding main and main never moves between a Landing's rebase and its fast-forward; then clear open Diagram Debt."""
    from coordinator import committer
    try:
        saved = committer.change("design-save", message=message)
    except bus.Refused as e:
        raise SaveError(str(e)) from None
    Effort.architect().log("design-saved", commit=saved["commit"], message=message)
    # A save brings DESIGN.md up to date with everything landed so far, so it clears every open diagram debt.
    cleared = bus.call("diagram.clear", note=f"architect save {saved['commit']}: {message}")["cleared"]
    return {**saved, "debt_cleared": cleared}


def commit(root: Path, message: str) -> dict:
    """The save itself, run only by the committer while it holds main: DESIGN.md alone is committed, anything else staged or
    changed is left as it is, and main is pushed."""
    from coordinator import system
    if git(root, "rev-parse", "--git-dir") != git(root, "rev-parse", "--git-common-dir"):
        raise SaveError("the Design Document is saved only from the main checkout")
    if not git(root, "status", "--porcelain", "--", DESIGN):
        raise SaveError(f"{DESIGN} has no changes to save")
    git(root, "add", "--", DESIGN)
    git(root, "commit", "-q", "-m", f"docs(design): {message}", "--only", "--", DESIGN)
    return {"saved": DESIGN, "commit": git(root, "rev-parse", "--short", "HEAD"),
            **system.push(root, git(root, "branch", "--show-current"))}


def owned() -> bool:
    """Whether an Architect is there to own unsaved DESIGN.md edits: one in its Lifecycle, or still running in a pane after it."""
    from coordinator import setup
    rec = bus.call("agent.get", id=ARCHITECT_AGENT) or {}
    return rec.get("lifecycle") in ("setting-up", "starting", "running", "stopping") or bool(setup.running(ARCHITECT_AGENT))


def orphans(caller: dict | None, message: str = "") -> dict:
    """The Overwatcher's hand on DESIGN.md edits no running Architect owns: set them aside as a diff under the Architect page
    (the default), or, with message saying what changed, commit them as the Architect's. Refused while an Architect runs, since
    its edits are its own, or when there is nothing unsaved. Logged on the Architect page's Journal either way."""
    from coordinator import committer
    if caller and caller["role"] != "overwatch":
        raise bus.Refused(f"{caller['id']} may not handle unsaved {DESIGN} edits: only the Overwatcher or Sean may")
    if owned():
        raise bus.Refused(f"an Architect is running and owns its unsaved {DESIGN} edits; it saves them with architect save")
    by = caller["id"] if caller else "sean"
    if message.strip():
        try:
            return {"orphans": "saved", **save(f"{message.strip()} (orphaned edits saved by {by})")}
        except SaveError as e:
            raise bus.Refused(str(e)) from None
    if not (kept := committer.set_aside(f"orphaned: no Architect running; set aside by {by}")):
        raise bus.Refused(f"{DESIGN} has no unsaved edits")
    return {"orphans": "set-aside", "kept": kept}


def end(caller: dict | None, why: str, root: Path = ROOT) -> dict:
    """The Architect ends its own Session once its work is saved; Sean, the system, and the Overwatcher may end it too.

    Refused (bus.Refused) while the Design Document has unsaved edits, or when no Architect is running. The Session ends
    in the background through ending.end, once the caller's turn is over (or after TURN_SECONDS), so the tool call that
    asked for it can return first; why is kept on its Lifecycle and the Architect page's Journal.
    """
    if caller and caller["role"] not in ("overwatch", "architect"):
        raise bus.Refused(f"{caller['id']} may not end the Architect: only the Architect itself, the Overwatcher, or Sean may")
    if git(root, "status", "--porcelain", "--", DESIGN):
        raise bus.Refused(f"{DESIGN} has unsaved edits; save them with `mcp__bus__architect_save`, then end")
    rec = bus.call("agent.get", id=ARCHITECT_AGENT) or {}
    if rec.get("lifecycle") not in ("starting", "running") or not rec.get("pane"):
        raise bus.Refused(f"the Architect is not running (it is {rec.get('lifecycle') or 'unknown to the bus'})")
    reason = f"ended itself: {why}" if caller and caller["role"] == "architect" else f"ended by {caller['id'] if caller else 'Sean'}: {why}"
    background(finish, rec["pane"], reason)
    return {"ending": ARCHITECT_AGENT, "pane": rec["pane"], "why": reason, "next": "end your turn now; the Session exits once it is over"}


def background(fn, *args) -> None:
    threading.Thread(target=fn, args=args, daemon=True).start()


def finish(pane: str, why: str) -> None:
    deadline = time.monotonic() + TURN_SECONDS
    while time.monotonic() < deadline and working(pane):
        time.sleep(1)
    page = Effort.architect()
    try:
        how = ending.end(pane, ARCHITECT_AGENT, "stopped", why)
    except AgentError as e:
        page.log("end-failed", agent=ARCHITECT_AGENT, why=why, error=str(e))
        return
    page.log("ended", agent=ARCHITECT_AGENT, why=why, how=how)


def working(pane: str) -> bool:
    try:
        return (herdr.agent_by_pane(pane) or {}).get("agent_status") == "working"
    except herdr.HerdrError:
        return False


MEETING = ("Meeting with Sean: he joins you by Remote Control as architect. Wait for him; once your work is saved and he says ok, "
           "bye, or done, end your Session with mcp__bus__architect_end.")


def meet(interrupt: bool = False, wait: bool = False) -> dict:
    """Sean's Start meeting button, and the Overwatcher's architect_meet when Sean asks it for one: a fresh Architect for a
    meeting with Sean, started in the background (or before returning, with wait, for a command whose process then exits).

    Returns at once with `meeting`: `starting` once asked for, `on` while one runs, or `review` while a Plan review runs, which
    starts nothing unless asked again with interrupt: the review then goes back in the Architect Queue and its Session is ended
    before the meeting starts. Refused (bus.Refused) while Sean's pause holds the Architect page. A meeting always starts on a
    clean DESIGN.md: edits no one saved are set aside in a file the meeting is told about, never committed or lost.
    """
    from coordinator import setup
    got = bus.call("architect.meeting", interrupt=interrupt, panes=setup.running(ARCHITECT_AGENT))
    if got["meeting"] != "start":
        return got
    if wait:
        convene(got.get("pane"))
    else:
        background(convene, got.get("pane"))
    return {"meeting": "starting", **({"interrupted": got["interrupted"]} if got.get("interrupted") else {})}


def convene(pane: str | None) -> None:
    page = Effort.architect()
    try:
        if pane:
            page.log("review-interrupted", agent=ARCHITECT_AGENT, why="Sean started a meeting; the review waits in the queue again")
            ending.end(pane, ARCHITECT_AGENT, "stopped", "interrupted for a meeting with Sean", interrupt=True)
        from coordinator import committer
        kept = committer.set_aside("a meeting starts on a clean DESIGN.md")
        note = f" Unsaved {DESIGN} edits from an earlier Session were set aside in {kept}; go over them with Sean." if kept else ""
        started = start(task=MEETING + note)
        page.log("meeting-started", agent=ARCHITECT_AGENT, pane=started.get("pane"), **({"set_aside": str(kept)} if kept else {}))
    except (Exception, SystemExit) as e:
        page.log("meeting-failed", agent=ARCHITECT_AGENT, error=f"{type(e).__name__}: {e}"[:300])
    finally:
        bus.call("architect.met")


def set_aside(root: Path, into: str) -> str | None:
    """Run only by the committer while it holds main: put DESIGN.md back to its last save, keeping any unsaved edits as a diff
    in the directory into; the diff's path, or None when there was nothing to keep."""
    if not git(root, "status", "--porcelain", "--", DESIGN):
        return None
    kept = Path(into) / f"{datetime.now().strftime('%Y%m%d-%H%M%S')}.diff"
    kept.parent.mkdir(parents=True, exist_ok=True)
    kept.write_text(git(root, "diff", "HEAD", "--", DESIGN) + "\n")
    git(root, "checkout", "HEAD", "--", DESIGN)
    return str(kept)


def call_meeting(caller: dict | None, issue: str) -> dict:
    """Mid-review, the Architect turns its Session into a meeting with Sean about an architecture-level issue.

    Same Session, same queue item, same Slot, so there is still one Architect: the item is marked a meeting on the bus
    (`architect.call_meeting`), so the queue takes nothing and the quiet-meeting job applies, and the Architect page shows it
    in a meeting. Remote Control is turned on through the Outbox (`/remote-control architect`, Session control) unless its
    Launch Check already found it on, and the issue is posted as a Decision on the Architect page, after a working Status
    Report when the latest is final, since no Decision is posted on a done page. If Sean does not join, the review finishes
    or the quiet time ends it, and the Decision stays open. Refused (bus.Refused) to anyone but the Architect, or outside a
    running review.
    """
    from coordinator import outbox, setup
    if not caller or caller["role"] != "architect":
        raise bus.Refused("only the Architect turns its review into a meeting with Sean")
    if not issue.strip():
        raise bus.Refused("name the architecture issue the meeting is about")
    item = bus.call("architect.call_meeting", issue=issue, panes=setup.running(ARCHITECT_AGENT))
    rec = bus.call("agent.get", id=ARCHITECT_AGENT) or {}
    typed = None
    if (rec.get("launch") or {}).get("remote_control") != ARCHITECT_AGENT and rec.get("pane"):
        typed = f"/remote-control {ARCHITECT_AGENT}"
        outbox.queue(rec["pane"], typed)
    page = Effort.architect()
    if (page.reports(1) or [{}])[0].get("state") in FINAL_STATES:
        page.report("working", f"Asked Sean for a meeting about: {issue}", [], [], short="Meeting asked")
    work = architect_queue.describe(item)
    pid = page.add_pending(agent=ARCHITECT_AGENT, about="Architecture meeting",
                           context=(f"The Architect, reviewing {work} ({item['id']}), asks for a meeting about: {issue}. Join it in the "
                                    f"Claude app as {ARCHITECT_AGENT}. If you do not join within {QUIET_SECONDS // 60} quiet minutes, the "
                                    f"review finishes or ends without you and this stays open."),
                           choices=["Joining now", "Not now: finish the review without me"], thread=[],
                           background=(f"The Architect was running {work} from the Architect Queue, with no Remote Control, and met an "
                                       f"architecture-level issue it cannot settle alone: {issue}. It has turned that run into a "
                                       f"meeting and keeps reviewing while it waits for you."))
    page.log("meeting-called", agent=ARCHITECT_AGENT, item=item["id"], issue=issue, decision=pid, **({"typed": typed} if typed else {}))
    return {"meeting": item["id"], "decision": pid, "remote_control": ARCHITECT_AGENT, **({"typed": typed} if typed else {}),
            "next": (f"Send Sean a PushNotification now, one line naming {pid} and the issue. Then go on with the review while you "
                     f"wait; once he joins, talk it through and save with architect save. If he does not join within "
                     f"{QUIET_SECONDS // 60} quiet minutes your Session is ended for you, leaving {pid} open.")}


# How long a meeting may sit waiting on Sean before the server ends it; shorter than the Reaper's hour (reaper.IDLE_SECONDS).
QUIET_SECONDS = 600
QUIET_EVERY = 60


def quiet(rec: dict, view: dict, review: bool, now: float) -> int | None:
    """Minutes a meeting has waited on Sean once past QUIET_SECONDS, else None.

    Waiting on Sean: the Architect is running, not on a Plan review, shown by Herdr idle at its prompt in its own pane with no
    Dialog, and silent (the bus's `seen`, else when it entered its Lifecycle) for QUIET_SECONDS.
    """
    from coordinator.reaper import AT_PROMPT
    if review or not view.get("ok") or rec.get("lifecycle") != "running" or rec.get("dialog") or not rec.get("pane"):
        return None
    here = next((a for a in view.get("agents", []) if a.get("pane_id") == rec["pane"]), None)
    if not here or here.get("agent_status") not in AT_PROMPT:
        return None
    if rec.get("session") and (here.get("agent_session") or {}).get("value") not in (None, rec["session"]):
        return None
    since = max((datetime.fromisoformat(t).timestamp() for t in (rec.get("seen"), rec.get("lifecycle_at")) if t), default=now)
    return int((now - since) // 60) if now - since >= QUIET_SECONDS else None


def reviewing() -> bool:
    """Whether the Architect is on queued work, not a meeting, as the Architect Queue says (architect_queue.py)."""
    return bus.call("architect.queue")["mode"] == "review"


def quiet_step(root: Path = ROOT) -> dict:
    """The quiet-meeting server job: end a meeting left waiting on Sean past QUIET_SECONDS, through finish (ending.end).

    With unsaved DESIGN.md edits it is never ended, since saving is the Architect's own: why is logged on the Architect page's
    Journal instead, once per quiet spell.
    """
    from coordinator import mirror
    rec = bus.call("agent.get", id=ARCHITECT_AGENT) or {}
    if quiet(rec, mirror.view(), reviewing(), time.time()) is None:
        return {"ended": None}
    rec = bus.call("agent.get", id=ARCHITECT_AGENT) or {}
    if (minutes := quiet(rec, mirror.refresh(), reviewing(), time.time())) is None:
        return {"ended": None}
    if git(root, "status", "--porcelain", "--", DESIGN):
        spell = rec.get("seen") or rec.get("lifecycle_at")
        page = Effort.architect()
        if not any(e.get("event") == "quiet-unsaved" and e.get("since") == spell for e in page.journal(50)):
            page.log("quiet-unsaved", agent=ARCHITECT_AGENT, since=spell,
                     why=f"the meeting has waited on Sean {minutes} minutes but {DESIGN} has unsaved edits, so it was not ended; "
                         f"the Architect saves them with architect save, then ends")
        return {"ended": None, "kept": f"{DESIGN} has unsaved edits"}
    finish(rec["pane"], f"quiet meeting: waited on Sean {minutes} minutes")
    return {"ended": ARCHITECT_AGENT, "minutes": minutes}


def meet_tool(caller: dict | None, interrupt: bool = False) -> dict:
    """The Overwatcher opens a meeting for Sean when he asks for one: the same code as his Start meeting button (meet), run in
    the web server so its background start outlives the call."""
    if caller and caller["role"] != "overwatch":
        raise bus.Refused(f"{caller['id']} may not open a meeting with the Architect: only Sean's Start meeting button or the Overwatcher may")
    return meet(interrupt)


# MCP tools that run in the web server outside the bus lock, like repair.TOOLS: name -> (description, schema, function).
TOOLS = {
    "architect_orphans": ("Overwatcher: handle unsaved DESIGN.md edits in the main checkout that no running Architect owns (left by one "
                          "that ended), which block every land. By default they are set aside as a diff under the Architect page, never "
                          "lost; with message saying what changed they are committed and pushed as the Architect's. Refused while an "
                          "Architect runs. Logged on the Architect page.",
                          {"type": "object", "properties": {"message": {"type": "string"}}, "additionalProperties": False}, orphans),
    "architect_end": ("Architect: end your own Session once your work is saved (DESIGN.md committed with architect save, or nothing to save) and "
                      "Sean said ok, bye, or done. Refused while DESIGN.md has unsaved edits. Give why in a few words; it is kept on your "
                      "Lifecycle. End your turn right after; the Session exits once it is over.",
                      {"type": "object", "properties": {"why": {"type": "string"}}, "required": ["why"], "additionalProperties": False}, end),
    "architect_meet": ("Overwatcher, only when Sean asks to talk to the Architect: open a meeting for him, exactly as his Start meeting "
                       "button does. Returns meeting starting, on (one runs), or review (a Plan review runs; ask again with interrupt "
                       "true to put it back in the queue and start the meeting). Queue work goes through architect_start instead.",
                       {"type": "object", "properties": {"interrupt": {"type": "boolean"}}, "additionalProperties": False}, meet_tool),
    "architect_call_meeting": ("Architect, during a queued review only: turn this Session into a meeting with Sean about an architecture-level "
                               "issue the review cannot settle alone. Name the issue in a sentence. Same Session and Slot; Remote Control is "
                               "turned on, the issue is posted as a Decision on the Architect page, and you then send Sean a PushNotification. "
                               "If he does not join within the quiet time, the review finishes or ends and the Decision stays open.",
                               {"type": "object", "properties": {"issue": {"type": "string"}}, "required": ["issue"], "additionalProperties": False},
                               call_meeting),
}
