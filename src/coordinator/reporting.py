from datetime import datetime, timezone

from coordinator import decisions, herdr, plans
from coordinator.effort import Effort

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
