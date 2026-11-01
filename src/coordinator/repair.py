"""Repair tools: every repair the system can make for itself is one call, as a bus MCP tool and a `coord repair` command.

Sean: "The bus should have tools to repair things for you so you don't have to figure things out and do it yourself."
And: "if you can't do something, an MCP tool is missing or broken."

Each tool takes its caller, the agent the bus found by its token (None for Sean and the system's own processes), and
checks who may use it: the Overwatcher always, an agent's lead for that agent, and a Coordinator or the Maintainer for
its own Effort's state. They run outside the bus lock, since they drive Herdr and git, and change the bus only through
its ops.
"""
import json
import shutil
import subprocess
from pathlib import Path

from coordinator import agents, bus, candidate, effort as efforts, ending, herdr, legacy, readiness, reports, restart, system
from coordinator.bus import Refused
from coordinator.effort import MAINTENANCE_PREFIX, Effort, agent_name
from coordinator.lifecycle import LIVE

DIFF_LIMIT = 200_000
ADOPTED = ("Your Session was restarted with its bus identity and the bus MCP tools (mcp__bus__*). Read your bus inbox, check git "
           "status and your Task, then carry on from where you were; if you were waiting on something, say what and stop.")
WORKERS = ("maintenance", "harness")


def may(caller: dict | None, agent: dict | None = None, what: str = "do this") -> None:
    """Sean, the system, and the Overwatcher may do anything here; an agent's lead may act on that agent."""
    if not caller or caller["role"] == "overwatch":
        return
    if agent and caller["id"] == agent.get("lead"):
        return
    raise Refused(f"{caller['id']} may not {what}: only the Overwatcher" + (f" or {agent['id']}'s lead, {agent.get('lead')}," if agent else "") + " may")


def record(agent_id: str) -> dict:
    found = bus.call("agent.get", id=agent_id)
    if not found:
        raise Refused(f"no agent {agent_id} on the bus")
    return found


def live_agents() -> dict[str, dict]:
    return {a["pane_id"]: a for a in herdr.snapshot().get("agents", [])}


def in_repo(cwd: str | None) -> bool:
    # A Session in this repo gets the bus MCP server from its .mcp.json, flags or not.
    return bool(cwd) and Path(cwd).resolve().is_relative_to(bus.MAIN.resolve())


def agents_check(caller: dict | None) -> list[dict]:
    """Agents needing repair: running without a bus identity, without the bus MCP tools or a claimed Session (both
    fixed by adopt), or with a lead that left its Lifecycle (fixed by settle)."""
    live = live_agents()
    known = bus.read(["agents"], {})
    found = []
    for agent_id, role, effort, lead, pane, where in restart.expected():
        if agent_id not in known and pane in live:
            found.append({"agent": agent_id, "role": role, "effort": effort, "pane": pane, "problems": ["no bus identity"], "fix": f"adopt {agent_id}"})
    for a in known.values():
        if a.get("lifecycle") not in LIVE or a.get("kind", "claude") != "claude":
            continue
        problems, fix = [], None
        if not a.get("session"):
            problems.append("no Session has claimed its ID")
        if not a.get("mcp") and not in_repo(a.get("cwd")):
            problems.append("launched without the bus MCP tools")
        elif a.get("pane") in live and restart.bare(a["pane"]) and not in_repo(a.get("cwd")):
            problems.append("running without its --mcp-config")
        if problems:
            fix = "Sean restarts his own Session; this repo's .mcp.json gives it the bus tools" if a["role"] == "overwatch" else f"adopt {a['id']}"
        lead = a.get("lead")
        if lead and (known.get(lead) or {}).get("lifecycle") not in LIVE:
            problems.append(f"its lead {lead} is {(known.get(lead) or {}).get('lifecycle') or 'unknown to the bus'}")
            fix = f"{fix}, then settle {a['id']}" if fix else f"settle {a['id']}"
        if problems:
            found.append({"agent": a["id"], "role": a["role"], "effort": a.get("effort", ""), "pane": a.get("pane"), "problems": problems, "fix": fix})
    return found


def overwatch_workspace(live: dict) -> str | None:
    pane = (bus.call("agent.get", id="overwatch") or {}).get("pane")
    return (live.get(pane) or {}).get("workspace_id")


def adopt(caller: dict | None, agent: str) -> dict:
    """Give a Session that predates the bus its identity and the bus MCP tools: register it if the bus does not know it,
    then restart it in place resuming its own Session, with its full launch flags."""
    rec = bus.call("agent.get", id=agent)
    expected = next((e for e in restart.expected() if e[0] == agent), None)
    if not rec and not expected:
        raise Refused(f"{agent} is not on any Roster, nor a Coordinator or Planner the system started")
    view = rec or {"id": agent, "role": expected[1], "effort": expected[2], "lead": expected[3], "pane": expected[4]}
    may(caller, view, f"adopt {agent}")
    if view["role"] == "overwatch":
        raise Refused("the Overwatcher restarts itself in place with mcp__bus__restart_overwatcher (or `mise run coord -- restart-overwatcher` "
                      "before it has bus tools), resuming its own Session with this repo's .mcp.json")
    live = live_agents()
    here = live.get(view.get("pane") or "")
    session = view.get("session") or ((here or {}).get("agent_session") or {}).get("value")
    if not session:
        raise Refused(f"{agent} has no Session to resume, so a restart would lose its work; start it fresh instead")
    if here and here.get("agent_status") not in ("idle", "done"):
        raise Refused(f"{agent} is {here.get('agent_status')}; adopt it once Herdr shows it idle, so no turn is cut off")
    if here and not agents.at_prompt(view["pane"]):
        raise Refused(f"{agent} is showing a Dialog; answer it first")
    if not rec:
        restart.register(agent, expected[1], expected[2], expected[3], expected[4], live, **expected[5])
    where = restart.bring_back({**record(agent), "session": session}, live, brief=ADOPTED, workspace=overwatch_workspace(live))
    return {"adopted": agent, "session": session, "pane": where, "agent": {k: record(agent).get(k) for k in ("lifecycle", "mcp", "session")}}


def merged(branch: str) -> bool:
    main = system.git(system.ROOT, "branch", "--show-current")
    return subprocess.run(["git", "-C", str(system.ROOT), "merge-base", "--is-ancestor", branch, main], capture_output=True).returncode == 0


def retire(caller: dict | None, agent: str, why: str | None = None) -> dict:
    """Close a worker whose work is done: landed (its branch is on main, or equals it) or released. Its Claude exits, its
    pane closes, its worktree is removed, and its branch is deleted; this needs nothing from land, so it works while
    land is broken. Uncommitted work refuses it, and a released branch with commits not on main is kept. A worker still
    running a Work Queue item never landed it, so retire needs why, and closes the item with it."""
    from coordinator import cli
    rec = record(agent)
    may(caller, rec, f"retire {agent}")
    if rec["role"] not in WORKERS and not rec.get("branch"):
        raise Refused(f"{agent} is a {rec['role']} agent, not a worker in its own worktree; retire closes only workers")
    if rec.get("lifecycle") == "retired":
        raise Refused(f"{agent} is already retired")
    branch = rec.get("branch")
    if rec.get("lifecycle") == "released":
        reason = "released"
    elif branch and merged(branch):
        reason = "landed"
    else:
        raise Refused(f"{agent}'s branch {branch or '(none)'} has commits not on main; land it, or release it first")
    cwd = rec.get("worktree") or rec.get("cwd")
    if cwd and Path(cwd).is_dir() and (dirty := agents.unsaved(cwd)):
        raise Refused(f"{agent} has uncommitted work in {cwd}: {', '.join(dirty[:10])}; commit or drop it first")
    items = bus.call("work.of", worker=agent)
    if items and not (why or "").strip():
        named = ", ".join(f"{i['id']} ({i['piece']})" for i in items)
        raise Refused(f"{agent} is running Work Queue item {named}, which never landed: pass why to retire it and close the item, or land it")
    effort = Effort.current(rec["effort"])
    member = cli.worker(effort, agent)
    done = cli.retire(effort, agent, member)
    if branch and done.get("branch") != "deleted":
        done["branch"] = "kept: it has commits not on main"
    closed = [bus.call("work.close", id=i["id"], note=f"{agent} retired without a land: {why}")["id"] for i in items]
    return {"retired": agent, "why": reason, **done, **({"closed": closed} if closed else {})}


def settle(caller: dict | None, agent: str, action: str = "lead", lead: str | None = None) -> dict:
    """An agent whose lead left its Lifecycle: give it a new lead (the Overwatcher by default), stop it, or retire it."""
    if caller and caller["role"] != "overwatch":
        raise Refused("only the Overwatcher or Sean settles an agent whose lead is gone")
    rec = record(agent)
    old = rec.get("lead")
    state = (bus.call("agent.get", id=old) or {}).get("lifecycle") if old else None
    if old and state in LIVE:
        raise Refused(f"{agent}'s lead {old} is {state}; nothing to settle")
    effort = Effort.current(rec.get("effort") or None)
    if action == "lead":
        new = lead or "overwatch"
        if (bus.call("agent.get", id=new) or {}).get("lifecycle") not in LIVE:
            raise Refused(f"{new} is not running, so it cannot lead {agent}")
        bus.call("agent.update", id=agent, lead=new)
        effort.log("settled", agent=agent, lead=new, was=old)
        return {"settled": agent, "lead": new, "was": old}
    if action == "stop":
        ending.end(rec.get("pane"), agent, "stopped", f"its lead {old} is {state or 'gone'}")
        effort.log("settled", agent=agent, stopped=True, was=old)
        return {"settled": agent, "stopped": True, "was": old}
    if action == "retire":
        return retire(caller, agent)
    raise Refused("action is lead, stop, or retire")


def effort_of(token: str) -> tuple[Effort, Path]:
    # An Effort found by its token without creating it, and the folder its old files were moved to by the bus import.
    if token in ("", "overwatch"):
        return Effort("overwatch", efforts.OVERWATCH, ["overwatch"]), bus.DIR / "legacy" / "overwatch"
    if token in ("harness:", "architect:"):
        page = token[:-1]
        return Effort(page, getattr(efforts, page.upper()), [page]), bus.DIR / "legacy" / page
    if token.startswith(MAINTENANCE_PREFIX):
        slug = token[len(MAINTENANCE_PREFIX):]
        return Effort(slug, efforts.MAINTENANCE / slug, ["maintenance", slug]), bus.DIR / "legacy" / "maintenance" / slug
    return Effort(token, efforts.EFFORTS / token), bus.DIR / "legacy" / "efforts" / token


def roster_role(rec: dict) -> str:
    return {"repo": "dev"}.get(rec["role"], rec["role"])


def effort_check(caller: dict | None, effort: str, restore: bool = False) -> dict:
    """Check an Effort's state against the bus and Herdr, and with restore put back what can be put back: state lost
    from the bus but kept in tmp/bus/legacy, Roster entries of agents that left, Roster entries missing for agents in
    their Lifecycle, and panes the Roster or settings have wrong."""
    if caller and caller["role"] not in ("overwatch", "coordinator", "maintainer"):
        raise Refused("only the Overwatcher, a Coordinator, or the Maintainer checks Effort state")
    if caller and caller["role"] == "coordinator" and caller["effort"] != effort:
        raise Refused("a Coordinator checks only its own Effort")
    if caller and caller["role"] == "maintainer" and not effort.startswith(MAINTENANCE_PREFIX):
        raise Refused("the Maintainer checks only Maintenance Efforts")
    work, kept = effort_of(effort)
    problems, fixed = [], []
    if not work.exists:
        if not (kept / "effort.json").exists():
            raise Refused(f"no Effort {effort or 'overwatch'} on the bus, and no old files for it in {kept}")
        problems.append(f"its state is missing from the bus; its old files are in {kept}")
        if restore:
            bus.write(work.key, legacy.effort_state(kept, []))
            fixed.append(f"state imported from {kept}")
    known = bus.read(["agents"], {})
    running = {a["pane_id"] for a in bus.read(["herdr", "agents"], [])}
    roster = work.roster
    for name, member in roster.items():
        rec = known.get(name)
        if not rec and member.get("pane_id") in running:
            problems.append(f"{name} is on the Roster and running but unknown to the bus (adopt {name})")
        elif not rec:
            # A reaped agent can still be resumed from its Session, so it is never discharged here.
            problems.append(f"{name} is on the Roster but neither on the bus nor running; resume it with tell, or release it")
        elif rec.get("lifecycle") in ("retired", "released"):
            problems.append(f"{name} is {rec['lifecycle']} but still on the Roster")
            if restore:
                work.discharge(name)
                fixed.append(f"{name} discharged from the Roster")
        elif rec.get("pane") and member.get("pane_id") != rec["pane"]:
            problems.append(f"{name}'s Roster pane is {member.get('pane_id')}, the bus has {rec['pane']}")
            if restore:
                work.update_member(name, pane_id=rec["pane"])
                fixed.append(f"{name}'s Roster pane set to {rec['pane']}")
    for rec in known.values():
        if rec.get("effort", "") != work.token or rec.get("lifecycle") not in LIVE or rec["role"] in ("coordinator", "planner", "overwatch") or rec["id"] in roster:
            continue
        problems.append(f"{rec['id']} is {rec['lifecycle']} for this Effort but missing from its Roster")
        if restore:
            work.enlist(rec["id"], pane_id=rec.get("pane"), repo=rec.get("repo") or rec.get("cwd"), cwd=rec.get("cwd"), role=roster_role(rec),
                        kind=rec.get("kind", "claude"), mode=f"worktree:{rec['branch']}" if rec.get("branch") else "main",
                        **({"session": rec["session"]} if rec.get("session") else {}), **({"workspace": rec["workspace"]} if rec.get("workspace") else {}))
            fixed.append(f"{rec['id']} put back on the Roster")
    if work.key[0] == "efforts":
        coordinator = known.get(agent_name("coord", work.slug)) or {}
        pane = work.settings.get("coordinator_pane")
        if coordinator.get("pane") and coordinator.get("lifecycle") in LIVE and pane != coordinator["pane"]:
            problems.append(f"its settings say the Coordinator is in {pane}, the bus has {coordinator['pane']}")
            if restore:
                work.update_settings(coordinator_pane=coordinator["pane"])
                fixed.append(f"coordinator_pane set to {coordinator['pane']}")
        for name in ("orders.md", "policy.md"):
            if not (work.dir / name).exists():
                problems.append(f"{work.dir / name} is missing; it is Sean's to rewrite, not restored")
    if work.dir.is_dir() and (stale := sorted(n for n in [*legacy.JSON, *legacy.LINES] if (work.dir / n).exists())):
        problems.append(f"old state files still in {work.dir}: {', '.join(stale)}; the bus is the authority and they are not read")
    if found := reports.contradiction(bus.read(work.key, {})):
        problems.append(f"its latest report is {found['state']} while Decisions are open ({reports.listed(found['open'])}): {found['fix']}")
    if fixed:
        work.log("state-restored", fixed=fixed)
    return {"effort": effort or "overwatch", "ok": not problems, "problems": problems, **({"fixed": fixed} if restore else {})}


def worker_diff(caller: dict | None, agent: str, file: str | None = None) -> dict:
    """A worker's branch head, commits, stat, and uncommitted files against main, for whoever lands it (the Overwatcher's Guard keeps it
    out of git); the diff of one file only when asked, since a whole branch's diff is too big to read in one tool result."""
    rec = record(agent)
    may(caller, rec, f"read {agent}'s diff")
    cwd = rec.get("worktree") or rec.get("cwd")
    if not cwd or not Path(cwd).is_dir():
        raise Refused(f"{agent} has no checkout on disk ({cwd})")
    main = system.git(system.ROOT, "branch", "--show-current")
    files = system.git(cwd, "diff", "--name-only", f"{main}...HEAD").splitlines()
    seen = {"agent": agent, "branch": system.git(cwd, "branch", "--show-current"), "head": system.git(cwd, "rev-parse", "HEAD"), "base": main,
            "commits": system.git(cwd, "log", "--oneline", f"{main}..HEAD").splitlines(),
            "stat": system.git(cwd, "diff", "--stat", f"{main}...HEAD"), "files": files, "uncommitted": agents.unsaved(cwd)}
    if file is None:
        return seen
    if file not in files:
        raise Refused(f"{file} is not changed on {agent}'s branch; its changed files are: {', '.join(files) or 'none'}")
    diff = system.git(cwd, "diff", f"{main}...HEAD", "--", file)
    return {**seen, "file": file, "diff": diff[:DIFF_LIMIT], **({"truncated": len(diff)} if len(diff) > DIFF_LIMIT else {})}


def ready_check(caller: dict | None, agent: str | None = None) -> dict:
    """A worker's check before it reports ready to land (candidate.ready, the one judge with Landing), on its own worktree by default; its lead and the Overwatcher may
    check any worker they could land."""
    if agent is None:
        if not caller:
            raise Refused("name the worker to check")
        agent = caller["id"]
    rec = record(agent)
    if not caller or caller["id"] != agent:
        may(caller, rec, f"check {agent}'s worktree")
    cwd = rec.get("worktree") or rec.get("cwd")
    if not cwd or not Path(cwd).is_dir():
        raise Refused(f"{agent} has no checkout on disk ({cwd})")
    try:
        found = candidate.ready(cwd, rec.get("role"))
    except system.LandError as e:
        raise Refused(e.why) from None
    if caller and caller["id"] == agent:
        # Reporting ready freezes the worktree at this head until its land runs (readiness.py).
        found["frozen"] = readiness.mark(agent, found["head"])["ready"]
    return {"agent": agent, **found}


def ready_clear(caller: dict | None, agent: str, why: str) -> dict:
    """Lift a worker's ready mark so its worktree may change again, telling it why."""
    may(caller, record(agent), f"clear {agent}'s ready mark")
    return readiness.clear(agent, why) or {"id": agent, "cleared": None, "why": f"{agent} had no ready mark"}


def ready_approve(caller: dict | None, agent: str, head: str) -> dict:
    """The worker's lead approves it to land at head (a full or short hash), refused unless the bus marks it ready at that same
    head; the approval records the head and its commits past main beside the mark, which land reads."""
    rec = record(agent)
    if caller and caller["id"] != rec.get("lead"):
        raise Refused(f"{caller['id']} may not approve {agent}: only its lead, {rec.get('lead')}, approves it to land")
    cwd = rec.get("worktree") or rec.get("cwd")
    if not cwd or not Path(cwd).is_dir():
        raise Refused(f"{agent} has no checkout on disk ({cwd})")
    proc = subprocess.run(["git", "-C", cwd, "rev-parse", "--verify", "--quiet", f"{head}^{{commit}}"], capture_output=True, text=True)
    if proc.returncode != 0:
        raise Refused(f"{head} is not a commit in {agent}'s worktree; approve the head its ready_check reported")
    full = proc.stdout.strip()
    main = system.git(system.ROOT, "branch", "--show-current")
    commits = [{"sha": c["sha"], "subject": c["subject"], "patch": c["patch"]} for c in system.commits_of(cwd, main, full)]
    return readiness.approve(agent, full, commits, (caller or {}).get("id"))


REMOVED = bus.DIR / "removed"


def page_remove(caller: dict | None, effort: str, why: str) -> dict:
    """Remove an Effort or Maintenance Effort page made by mistake (no Roster, no open Decision, no running agent, no open
    Work Queue item): its bus state and folder are kept in tmp/bus/removed/, and the Overwatcher's Journal logs it."""
    role = (caller or {}).get("role")
    if caller and role not in ("overwatch", "maintainer"):
        raise Refused("only the Overwatcher or the Maintainer removes a page made by mistake")
    if role == "maintainer" and not effort.startswith(MAINTENANCE_PREFIX):
        raise Refused("the Maintainer removes only Maintenance Effort pages (maintenance:<slug>)")
    work, _ = effort_of(effort)
    removed = bus.call("page.remove", token=effort, why=why)
    kept = REMOVED / work.key[0] / f"{work.slug}-{efforts.now().replace(':', '')}"
    kept.mkdir(parents=True)
    (kept / "state.json").write_text(json.dumps(removed["state"], indent=2) + "\n")
    if work.dir.is_dir():
        shutil.move(str(work.dir), str(kept / "files"))
    Effort.overwatch().log("page-removed", token=effort, why=why, by=(caller or {}).get("id") or "sean", kept=str(kept))
    return {"removed": effort, "why": why, "kept": str(kept)}


NAME = {"type": "object", "properties": {"agent": {"type": "string"}}, "required": ["agent"], "additionalProperties": False}
# MCP tools that run here, outside the bus lock: name -> (description, input schema, function taking the caller first).
TOOLS = {
    "agents_check": ("Agents needing repair: running without a bus identity, without the bus MCP tools, with no claimed Session (fix: adopt), "
                     "or with a lead that left its Lifecycle (fix: settle). Each entry names its fix.",
                     {"type": "object", "properties": {}, "additionalProperties": False}, agents_check),
    "adopt": ("Give a Session that predates the bus its bus identity and MCP tools: registers it if needed, then restarts it in its pane resuming its "
              "own Session with its full flags. It must be idle at its prompt. The Overwatcher or the agent's lead.", NAME, adopt),
    "retire": ("Close a worker that is landed (branch on main or equal to it) or released: Claude exits, pane closes, worktree removed, branch "
               "deleted. Works while land is broken; refuses uncommitted work. A worker still running a Work Queue item needs why, which "
               "closes the item. The Overwatcher or the worker's lead.",
               {"type": "object", "properties": {"agent": {"type": "string"}, "why": {"type": "string"}}, "required": ["agent"],
                "additionalProperties": False}, retire),
    "settle": ("Settle an agent whose lead left its Lifecycle: action lead (to lead, default the Overwatcher), stop, or retire. The Overwatcher only.",
               {"type": "object", "properties": {"agent": {"type": "string"}, "action": {"type": "string", "enum": ["lead", "stop", "retire"]},
                                                 "lead": {"type": "string"}}, "required": ["agent"], "additionalProperties": False}, settle),
    "effort_check": ("Check an Effort's state (by token: slug, maintenance:<slug>, harness:, architect:, or overwatch) against the bus and Herdr; with "
                     "restore true, put back what can be put back. The Overwatcher, its Coordinator, or the Maintainer for Maintenance Efforts.",
                     {"type": "object", "properties": {"effort": {"type": "string"}, "restore": {"type": "boolean"}}, "required": ["effort"],
                      "additionalProperties": False}, effort_check),
    "page_remove": ("Remove an Effort or Maintenance Effort page made by mistake (token: slug or maintenance:<slug>), naming why: refused while "
                    "it has a Roster, an open Decision, a running agent, or an open Work Queue item. Its state and folder are kept in "
                    "tmp/bus/removed/ and the Overwatcher's Journal logs it. The Overwatcher, or the Maintainer for Maintenance Efforts.",
                    {"type": "object", "properties": {"effort": {"type": "string"}, "why": {"type": "string"}}, "required": ["effort", "why"],
                     "additionalProperties": False}, page_remove),
    "worker_diff": ("A worker's branch head (pass it to land as head), commit list, diff stat, changed files, and uncommitted files against "
                    "main, to review before landing; with file, also that one file's diff. The Overwatcher or the worker's lead.",
                    {"type": "object", "properties": {"agent": {"type": "string"}, "file": {"type": "string"}}, "required": ["agent"],
                     "additionalProperties": False}, worker_diff),
    "ready_check": ("Run before reporting ready to land: refused, naming each problem and its fix, unless your worktree is clean, on its "
                    "branch, not mid-rebase, with commits of its own, and on top of local main; else your branch, head, and commits, with "
                    "a report block to paste into the ready-to-land. Passing on your own worktree marks you ready at that head: your worktree is then "
                    "frozen (no git changes, no edits) until your land runs or your lead clears it. The Overwatcher or a worker's lead may name agent.",
                    {"type": "object", "properties": {"agent": {"type": "string"}}, "additionalProperties": False}, ready_check),
    "ready_clear": ("Clear a worker's ready mark, which its own passing ready_check set and which freezes its worktree (no git changes, no edits) "
                    "until its land runs; name why, which the worker is told. A refused land clears it by itself. The Overwatcher or the worker's lead.",
                    {"type": "object", "properties": {"agent": {"type": "string"}, "why": {"type": "string"}}, "required": ["agent", "why"],
                     "additionalProperties": False}, ready_clear),
    "ready_approve": ("Approve a worker you lead to land at head, the head its ready-to-land names: refused unless the bus marks it ready at that "
                      "same head (its own passing ready_check). Records the head and its commits; land then takes both from here, and anything "
                      "that clears the ready mark clears the approval. Only the worker's lead: the Maintainer for a Maintenance Agent, the "
                      "Overwatcher for a Harness Agent.",
                      {"type": "object", "properties": {"agent": {"type": "string"}, "head": {"type": "string"}}, "required": ["agent", "head"],
                       "additionalProperties": False}, ready_approve),
}


def run(name: str, caller: dict | None, /, **arguments):
    return TOOLS[name][2](caller, **arguments)


def caller() -> dict | None:
    """Who this process runs as, by its token; None for Sean and the system's own processes."""
    return bus.call("identify")
