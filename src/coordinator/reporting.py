import re
import subprocess
from datetime import datetime, timezone
from functools import lru_cache

from coordinator import bus, decisions, herdr, plans
from coordinator.effort import FINAL_STATES, Effort

# Journal events that are the Status Report bookkeeping itself, not work it should describe.
# Setup and Roster changes are not work either: a new Effort owes no report until something is done.
QUIET = {"report", "hold", "hold-cleared", "setting", "watch", "checkin", "keys", "thread", "created", "launched", "stopped", "enlisted", "discharged", "rehomed", "revived"}
COMMAND = "mcp__bus__report_set with state {state}{scope} and a summary of one paragraph in plain engineering terms"


def activity_after(effort: Effort, marker: str) -> bool:
    # Journal order, not timestamps: work logged in the same second as the report or Hold still counts as after it.
    journal = effort.journal(500)
    last = max((i for i, e in enumerate(journal) if e.get("event") == marker), default=-1)
    return any(e.get("event") not in QUIET for e in journal[last + 1:])


def anyone_working(effort: Effort) -> bool:
    panes = {m.get("pane_id") for m in effort.roster.values()}
    try:
        return any(a["pane_id"] in panes and a["agent_status"] == "working" for a in herdr.agents())
    except herdr.HerdrError:
        return False


def open_decisions(effort: Effort) -> bool:
    return any(pid not in decisions.answered(effort.pending) for pid in effort.pending)


def stale(effort: Effort, scope: str = "") -> str | None:
    """Why the last Status Report no longer matches what the system records, with the command that fixes it; None when it matches."""
    report = next(iter(effort.reports(1)), None)
    state = (report or {}).get("state")
    if state in ("done", "abandoned") or effort.settings.get("stopped"):
        return None
    if effort.settings.get("hold") and not (effort.is_maintenance and plan_done(effort.slug)):
        return None
    if not activity_after(effort, "report"):
        return None
    fix = COMMAND.format(scope=f", effort {scope}" if scope else "", state="{state}")
    hold = f"mcp__bus__hold with a reason{f', effort {scope}' if scope else ''}"
    name = f"Maintenance Effort {effort.slug}" if effort.is_maintenance else f"Effort {effort.slug}"
    if not report:
        return f"{name} has had activity but no Status Report: run `{fix.format(state='working')}` (or done, if it is finished)."
    if effort.is_maintenance:
        if (finished(effort.slug) or plan_done(effort.slug)) and state != "done":
            # Never demand the done report the report op would refuse: name the open Decisions to settle first.
            if why := effort.unsettled("done"):
                return f"every piece of Plan {effort.slug} sent to you has landed, but {why}"
            return f"every piece of Plan {effort.slug} sent to you has landed, but the {name} report still says {state}: run `{fix.format(state='done')}`, or `{hold}` if something is still owed."
        return None
    if state == "working" and not anyone_working(effort) and not effort.open_decisions():
        return (f"the {name} report says working, but no agent is working and no Decision is open: run `{fix.format(state='done')}` if the Orders are met, "
                f"`{fix.format(state='abandoned')}` if it is stopped for good, or `{hold}` if it is waiting for a named reason.")
    if state == "blocked" and not open_decisions(effort):
        return f"the {name} report says blocked, but no Decision is open: run `{fix.format(state='working')}` with what happens next, or done if it is finished."
    return None


def finished(slug: str) -> bool:
    # A Maintenance Effort is finished when every system piece of its Plan was routed and has landed.
    try:
        plan = plans.read(slug)
    except plans.PlanError:
        return False
    system = [p["id"] for p in plan["pieces"] if p["kind"] == "system"]
    landed = {e.get("piece") for e in Effort.maintenance(slug).journal(500) if e.get("event") == "landed"}
    return bool(system) and all(pid in landed for pid in system)


def git(*args: str) -> str:
    proc = subprocess.run(["git", "-C", str(bus.MAIN), *args], capture_output=True, text=True)
    return proc.stdout.strip() if proc.returncode == 0 else ""


@lru_cache(maxsize=64)
def _committed(slug: str, head: str) -> tuple[str, ...]:
    body = git("log", head, "--format=%B", "--fixed-strings", "--grep", f"Plan {slug}, piece")
    # The log is newest first; pieces read oldest first.
    return tuple(dict.fromkeys(reversed(re.findall(rf"Plan {re.escape(slug)}, piece ([\w-]+)", body))))


def committed(slug: str) -> tuple[str, ...]:
    """Pieces main's commits name with `Plan <slug>, piece <id>`: the record of every Landing, from before Landing logged them too."""
    head = git("rev-parse", "main")
    return _committed(slug, head) if head else ()


def landed(effort: Effort) -> list[str]:
    logged = [e["piece"] for e in effort.journal(500) if e.get("event") == "landed" and e.get("piece")]
    return list(dict.fromkeys([*logged, *(committed(effort.slug) if effort.is_maintenance else ())]))


def page_plans(effort: Effort) -> list[str]:
    return effort.settings.get("plans") or ([effort.slug] if effort.is_maintenance and effort.slug in plans.all_slugs() else [])


def standing(effort: Effort) -> dict | None:
    """For a page whose latest report is done or abandoned, what that rests on (landed pieces, results) and what is still
    open (Decisions, a Hold, Failures, Plan pieces not landed, a Plan not done), so Sean can tell at a glance; None otherwise."""
    report = next(iter(effort.reports(1)), None)
    if (report or {}).get("state") not in FINAL_STATES:
        return None
    pieces = landed(effort)
    why = ([f"landed {', '.join(pieces)}"] if pieces else []) + ([f"results: {', '.join(r['label'] for r in report['results'])}"] if report.get("results") else [])
    still = [f"Decision {d['id']}: {d['question']}" for d in effort.open_decisions()]
    if hold := effort.settings.get("hold"):
        still.append(f"Hold: {hold['reason']}")
    if failures := bus.call("failures", effort=effort.token):
        still.append(f"{len(failures)} open Failure{'s' if len(failures) > 1 else ''}")
    for slug in page_plans(effort):
        try:
            plan = plans.read(slug)
        except plans.PlanError:
            continue
        missing = [p["id"] for p in plan["pieces"] if p["kind"] == "system" and p["id"] not in pieces] if effort.is_maintenance else []
        if missing:
            still.append(f"Plan {slug}: {', '.join(missing)} not landed")
        if plan["status"] != "done":
            still.append(f"Plan {slug} is still {plan['status']}")
    return {"state": report["state"], "why": why, "open": still}


def plan_done(slug: str) -> bool:
    try:
        return plans.read(slug)["status"] == "done"
    except plans.PlanError:
        return False


STALE_HOLD_SECONDS = 86400


def stale_hold(effort: Effort) -> str | None:
    """A Hold set over a day ago on an Effort that has been active since, which likely should have been cleared."""
    hold = effort.settings.get("hold")
    if not hold or not hold.get("at"):
        return None
    try:
        age = (datetime.now(timezone.utc) - datetime.fromisoformat(hold["at"])).total_seconds()
    except ValueError:
        return None
    if age < STALE_HOLD_SECONDS or not activity_after(effort, "hold"):
        return None
    return f"Hold set {int(age // 3600)}h ago with activity since: {hold['reason']}"


def maintainer_reasons() -> list[str]:
    return [r for slug in Effort.maintenance_all() if (r := stale(Effort.maintenance(slug), slug))]
