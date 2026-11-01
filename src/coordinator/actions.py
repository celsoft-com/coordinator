"""Every agent action as a bus MCP tool, so an agent never needs the `coord` CLI.

Each tool runs one `coord` command as the agent that called it: the bus server checks the caller's role and scope,
then runs the landed CLI from the main checkout with the caller's own token, pane, and Effort, so every check the CLI
and the bus already make (routing, leads, slots, Holds) applies unchanged. A tool is one row in ACTIONS.
"""
import os
import subprocess
import sys
from dataclasses import dataclass
from functools import partial

from coordinator import bus, runs
from coordinator.bus import MAIN, Refused
from coordinator.effort import ARCHITECT_TOKEN, HARNESS_TOKEN

TIMEOUT = 900
# Never killed: a land stopped midway could leave main half landed; runs.py marks one past its hard limit overdue instead.
UNTIMED = {"land": None}
EFFORT_ROLES = ("coordinator", "maintainer", "harness", "architect", "overwatch")
LEAD_ROLES = ("coordinator", "maintainer", "overwatch")
EVERYONE = ("coordinator", "maintainer", "harness", "architect", "overwatch", "planner", "maintenance", "repo", "review", "quality")
SCOPE_HELP = ("Whose Effort: the Maintainer names its Maintenance Effort's slug; the Overwatcher may name any Effort token "
              "(a slug, maintenance:<slug>, harness:, or architect:); everyone else always acts on their own")


@dataclass(frozen=True)
class Param:
    name: str
    type: str = "string"
    flag: str | None = None  # None: positional
    required: bool = False
    help: str = ""


@dataclass(frozen=True)
class Action:
    command: tuple[str, ...]
    roles: tuple[str, ...]
    help: str
    params: tuple[Param, ...] = ()
    # effort: acts on the caller's Effort (scope); lead: also on one agent, named by `target`, the caller must lead;
    # plan: a Planner acts on its own Plan, the Overwatcher names one.
    scope: str | None = None
    target: str = "agent"


def P(name, help="", **kw) -> Param:
    return Param(name, help=help, **kw)


AGENT = P("agent", "the agent's ID", required=True)
TEXT = P("text", required=True)
PLAN = P("slug", "Overwatcher: the Plan's slug (a Planner always acts on its own)")

ACTIONS: dict[str, Action] = {
    # The Effort's own state on the Web Page.
    "report_set": Action(("report", "set"), EFFORT_ROLES, "Record the Effort's Status Report (state, summary, short chip text, results); results carry over unless replaced or dropped.", (
        P("state", "working, blocked, done, or abandoned", flag="--state", required=True), P("summary", flag="--summary", required=True),
        P("short", "a few words for the chip", flag="--short"), P("link", "results with a link, each [label, url]", type="pairs", flag="--link"),
        P("fact", "results without a link, each [label, value]", type="pairs", flag="--fact"), P("drop", "carried-over results to remove, by label", type="list", flag="--drop")), "effort"),
    "report_show": Action(("report", "show"), EFFORT_ROLES, "The Effort's latest Status Report, or the last N.", (P("history", type="integer", flag="--history"),), "effort"),
    "hold": Action(("hold",), EFFORT_ROLES, "Hold the Effort for a named reason to wait, or clear its Hold.", (P("reason"), P("clear", type="boolean", flag="--clear")), "effort"),
    "decide": Action(("decide",), EFFORT_ROLES, "Post a Decision for Sean to the Web Page; returns its id q<N>.", (
        P("about", "plain words: what is being worked on", flag="--about", required=True), P("context", "what this is and what each choice does", flag="--context", required=True),
        P("background", "plain words: what led to this question and what Sean needs to know to answer it from the Web Page", flag="--background", required=True),
        P("choice", "one per choice", type="list", flag="--choice"), P("agent", "the agent it is about, which gets the answer", flag="--agent"),
        P("repo", flag="--repo"), P("change", "for a PR, merge, or push: what it contains and where it goes", flag="--change")), "effort"),
    "note": Action(("note",), EFFORT_ROLES, "Reply to Sean on a Decision's web thread.", (P("id", "q<N>", required=True), TEXT), "effort"),
    "resolve": Action(("resolve",), EFFORT_ROLES, "Close a Decision with Sean's answer; delivers it to its agent when on the Roster.", (
        P("id", "q<N>", required=True), P("answer", flag="--answer"), P("agreed", type="boolean", flag="--agreed")), "effort"),
    "pending": Action(("pending",), EFFORT_ROLES, "The Effort's Decisions waiting on Sean.", (), "effort"),
    "log": Action(("log",), EFFORT_ROLES, "Append a note to the Effort's Journal.", (P("event", required=True), TEXT), "effort"),
    "journal": Action(("journal",), EFFORT_ROLES, "Recent Journal entries.", (P("limit", type="integer", flag="--limit"),), "effort"),
    "link": Action(("link",), EFFORT_ROLES + ("planner",), "The Web Page link to the Effort's card, or to a Plan.", (P("plan", flag="--plan"),), "effort"),
    "issue_log": Action(("issue", "log"), EFFORT_ROLES, "Record a Follow-Up: a side finding unrelated to the Effort's goal.", (
        P("title", flag="--title", required=True), P("details", flag="--details", required=True), P("repo", flag="--repo"),
        P("agent", flag="--agent"), P("branch", flag="--branch"), P("pr", flag="--pr")), "effort"),
    "issue_list": Action(("issue", "list"), EFFORT_ROLES, "Follow-Ups, oldest first.", (P("repo", flag="--repo"), P("open", "only open ones", type="boolean", flag="--open")), "effort"),
    "issue_close": Action(("issue", "close"), EFFORT_ROLES, "Close a Follow-Up with what was found or done.", (P("id", required=True), P("note", flag="--note", required=True)), "effort"),
    # Leading agents: the caller's own Roster, or any agent for the Overwatcher.
    "status": Action(("status",), LEAD_ROLES, "The Roster with live states, Session age, and model.", (), "effort"),
    "spawn": Action(("spawn",), LEAD_ROLES, "Start a new agent in a repo, on main or a new worktree, with its Task; refused without a Task, at a full slot, or at the Soft Limit.", (
        P("repo", "the repo checkout", required=True), P("worktree", "a new branch for its worktree", flag="--worktree"), P("base", flag="--base"),
        P("role", flag="--role"), P("for", "Review Agent: share this agent's checkout", flag="--for"), P("name", flag="--name"),
        P("kind", flag="--kind"),
        P("task", "the agent's Task, its opening message; this or task_file is required", flag="--task"),
        P("task_file", "an absolute path to a file holding the Task", flag="--task-file")), "effort"),
    "attach": Action(("attach",), LEAD_ROLES, "Put existing Herdr agents on the Roster and check in with each.", (
        P("targets", "pane ids or agent names", type="list", required=True), P("role", flag="--role"), P("name", flag="--name")), "effort"),
    "tell": Action(("tell",), LEAD_ROLES, "Send an agent you lead a Task or message through the bus (resumes a Reaped Agent first); expect is minutes to wait for a reply.", (
        AGENT, TEXT, P("expect", type="number", flag="--expect")), "lead"),
    "brief": Action(("brief",), LEAD_ROLES, "An agent's compact state: its open Dialog, or its last message.", (AGENT, P("limit", type="integer", flag="--limit")), "lead"),
    "checkin": Action(("checkin",), LEAD_ROLES, "Ask an agent for a short check-in and return it.", (AGENT,), "lead"),
    "choose": Action(("choose",), LEAD_ROLES, "Pick an option (number or label) in an agent's question Dialog, or type free text.", (AGENT, P("option", required=True)), "lead"),
    "approve": Action(("approve",), LEAD_ROLES, "Approve an agent's open permission or folder-trust Dialog.", (AGENT,), "lead"),
    "reply": Action(("reply",), LEAD_ROLES, "Gate a drafted reply to an agent through the Decision Gate: send it, or file it for Sean.", (
        P("agent", flag="--agent", required=True), P("request", flag="--request", required=True), P("draft", flag="--draft", required=True),
        P("category", flag="--category")), "lead"),
    "read": Action(("read",), LEAD_ROLES, "Raw recent output of an agent; last resort when brief is not enough.", (
        AGENT, P("lines", type="integer", flag="--lines"), P("visible", type="boolean", flag="--visible")), "lead"),
    "screen": Action(("screen",), LEAD_ROLES, "An agent's visible screen and Herdr state, whatever its state (working, blocked, idle); reads only, never types.", (AGENT,), "lead"),
    "keys": Action(("keys",), LEAD_ROLES, "Raw keys to an agent's UI; last resort when approve and choose do not fit.", (AGENT, P("keys", type="list", required=True)), "lead"),
    "rotate": Action(("rotate",), LEAD_ROLES, "Replace an idle agent's long-running Session with a fresh one, briefed from a Handoff Note.", (
        AGENT, P("force", type="boolean", flag="--force")), "lead"),
    "release": Action(("release",), LEAD_ROLES, "Take an agent off the Roster.", (AGENT,), "lead"),
    "label": Action(("label",), LEAD_ROLES, "Set an agent's Herdr tab to '<name> · <focus>'; empty text resets it.", (AGENT, P("text", "3-5 words; empty resets it to the bare name")), "lead"),
    "discover": Action(("discover",), LEAD_ROLES, "Live agents no Effort or the Overwatcher has claimed, one line each.", (), "effort"),
    "rehome": Action(("rehome",), LEAD_ROLES, "Move an agent's pane into the Herdr workspace that holds its checkout; it keeps running.", (AGENT,), "lead"),
    "close_pane": Action(("close-pane",), LEAD_ROLES, "Close a leftover bare-shell pane on your Roster or released from it; refuses while anything runs in it.", (
        P("target", "Roster name or pane id", required=True),), "effort"),
    "tell_overwatch": Action(("tell-overwatch",), ("coordinator",), "Send the Overwatcher a system-level message: a gap, struggle, lesson, or request to change the system.", (TEXT,), "effort"),
    "set": Action(("set",), ("coordinator",), "Change an Effort setting, such as threshold, only when Sean agreed; value is JSON.", (P("key", required=True), P("value", required=True)), "effort"),
    "save_archetype": Action(("save-archetype",), ("coordinator",), "Save this Effort's Orders, Policy, Precedents, and Lineup as an Archetype.", (P("name", required=True),), "effort"),
    "quality": Action(("quality",), ("coordinator", "overwatch"), "Quality Reviews: review, merged, or post take the Repo Agent; due lists every repo.", (
        P("action", "review, merged, due, or post", required=True), P("agent")), "effort"),
    # A lead's Work Queue on the bus (workqueue.py): the caller's own queue; the Overwatcher names any lead's.
    "work_add": Action(("work", "add"), LEAD_ROLES, "Add a piece to your Work Queue, word for word, at the end of its priority band (quality, bus, web, other); an open duplicate is returned as it is; warns when the default worker name would be over Herdr's 32 characters.", (
        P("effort", "its Effort: a Maintenance Effort's slug for the Maintainer", required=True), P("piece", "the piece's short name", required=True),
        P("text", "the piece's text, word for word as routed", flag="--text", required=True), P("priority", "quality, bus, web, or other", flag="--priority"),
        P("lead", "Overwatcher: whose queue", flag="--lead"), P("note", flag="--note"))),
    "work_list": Action(("work", "list"), LEAD_ROLES, "Your Work Queue in order, each item with its position, state (queued, held, running, landed, closed), worker, and text.", (
        P("lead", "Overwatcher: whose queue", flag="--lead"), P("of", "only one Effort's items, by its token", flag="--of"), P("all", "landed items too", type="boolean", flag="--all"))),
    "work_move": Action(("work", "move"), LEAD_ROLES, "Move a Work Queue item to a position inside its priority band, or change its priority (it goes to the end of the new band).", (
        P("id", "k<N>", required=True), P("to", "its position, 1 first", type="integer", flag="--to"), P("priority", "quality, bus, web, or other", flag="--priority"))),
    "work_hold": Action(("work", "hold"), LEAD_ROLES, "Hold a Work Queue item for a named reason, or clear its Hold so it is queued again.", (
        P("id", "k<N>", required=True), P("reason", "why it waits"), P("clear", type="boolean", flag="--clear"))),
    "work_start": Action(("work", "start"), LEAD_ROLES, "Start a queued item's worker with its text as the Task, in one spawn; the Maintainer's defaults are this repo, maint/<slug>-<piece>, role maintenance, and name <slug>-<piece> fitted to Herdr's 32 characters; name overrides it.", (
        P("id", "k<N>", required=True), P("repo", flag="--repo"), P("worktree", flag="--worktree"), P("name", flag="--name"), P("role", flag="--role"))),
    "work_freeze": Action(("work", "freeze"), ("overwatch",), "Freeze new features, Sean's order: work_start refuses every other-priority item until lifted; why says whose order and until when, lift ends it.", (
        P("why", "why, quoting Sean's order"), P("lift", "lift the freeze", type="boolean", flag="--lift"))),
    "work_close": Action(("work", "close"), LEAD_ROLES, "Close an open Work Queue item that ends without a land (nothing to fix, work no longer wanted), with why.", (
        P("id", "k<N>", required=True), P("note", "why it closes", required=True))),
    "work_note": Action(("work", "note"), LEAD_ROLES, "Add a note to a Work Queue item, or correct one with replaces; what it said is kept.", (
        P("id", "k<N>", required=True), TEXT, P("replaces", "the note's number, 1 first, to correct instead of adding", type="integer", flag="--replaces"))),
    # Every agent's own card.
    "doing": Action(("doing",), EVERYONE, "Set your own short status, shown after your Herdr state on your Web Page card.", (TEXT,)),
    # The Architect's Design Document.
    "architect_save": Action(("architect", "save"), ("architect",), "Commit DESIGN.md alone on main and push it, clearing open Diagram Debt; message says what changed.", (
        P("message", "what changed in the design", required=True),)),
    # Planners and their Plans.
    "plan_check": Action(("plan", "check"), ("planner", "architect", "overwatch"), "Validate a Plan and say what blocks its handoff.", (PLAN,), "plan"),
    "plan_review": Action(("plan", "review"), ("architect",), "Record your verdict on a Plan as it stands now: accepted, or changes "
                          "asked, with why; handoff and route refuse a new Plan until it is accepted, and a Plan changed since needs a new review.", (
        P("slug", "the Plan's slug", required=True), P("verdict", "accepted or changes", required=True), P("note", "why, in a sentence", required=True)), "plan"),
    "plan_ask": Action(("plan", "ask"), ("planner",), "Ask the Overwatcher a question about the system; the answer comes back as OW>PLAN.", (PLAN, TEXT), "plan"),
    "plan_guidance": Action(("plan", "guidance"), ("planner",), "Send Sean's direction for every future Planner to the Overwatcher, quoting him exactly.", (PLAN, TEXT), "plan"),
    "plan_handoff": Action(("plan", "handoff"), ("planner",), "Hand your approved Plan to the Overwatcher; your Session exits when this turn ends.", (PLAN,), "plan"),
    "plan_answer": Action(("plan", "answer"), ("overwatch",), "Answer a Planner's question.", (PLAN, P("qid", required=True), TEXT), "plan"),
    "plan_tell": Action(("plan", "tell"), ("overwatch",), "Send a Planner a message; resumes it if needed.", (PLAN, TEXT), "plan"),
    "plan_lesson": Action(("plan", "lesson"), ("overwatch",), "Record a lesson from execution on a Plan.", (PLAN, TEXT), "plan"),
    "plan_route": Action(("plan", "route"), ("overwatch",), "Send a piece to the Maintainer (system), queued in its Work Queue, or a Coordinator as Orders (repo).", (
        PLAN, P("piece", required=True), P("to", "maintainer, an Effort slug, or new:SLUG", flag="--to", required=True),
        P("priority", "the Maintainer's Work Queue band: quality, bus, web, or other", flag="--priority")), "plan"),
    "plan_new": Action(("plan", "new"), ("overwatch",), "Open a Planner for a new Plan.", (PLAN, P("title", flag="--title"), P("brief", "Sean's opening words", flag="--brief")), "plan"),
    "plan_resume": Action(("plan", "resume"), ("overwatch",), "Reopen a Plan's Planner.", (PLAN,), "plan"),
    "plan_done": Action(("plan", "done"), ("overwatch",), "Mark a Plan done once every piece is delivered.", (PLAN,), "plan"),
    "plan_list": Action(("plan", "list"), ("architect", "overwatch"), "Every Plan: status, open questions, and where each piece went."),
    # The Overwatcher's own.
    "land": Action(("land",), ("overwatch",), "Land a Maintenance or Harness Agent's branch: tests, fast-forward main, install, push, tell agents, retire it. "
                   "Answers at once with its run id r<N>; the result (done with what landed, or refused with why) comes to your inbox as a run message and to the Effort's Journal.", (
        AGENT, P("head", "optional: land takes the head and commits the worker's lead approved with ready_approve, refused without an approval; "
                 "a head given here must equal the approved one", flag="--head")), "effort"),
    "restart_overwatcher": Action(("restart-overwatcher",), ("overwatch",), "Restart yourself in place once this turn ends: exit, then resume your own Session in your own pane with your bus tools."),
    "efforts": Action(("efforts",), ("architect", "overwatch"), "Every Effort and whether its Coordinator is running."),
    "architect_start": Action(("architect", "start"), ("overwatch",), "Queue a Task for the Architect on the Architect Queue; a fresh Architect runs it without Remote Control. "
                              "Refused with no Task: to open a meeting when Sean asks, use architect_meet.", (P("task", "what the Architect is to do"),)),
    "architect_stop": Action(("architect", "stop"), ("overwatch",), "Exit the Architect's Session cleanly; the next start is a fresh one."),
    "new": Action(("new",), ("overwatch",), "Create an Effort and launch its Coordinator.", (
        P("slug", required=True), P("archetype", flag="--archetype"), P("brief", "Sean's opening words", flag="--brief")), None),
    "launch": Action(("launch",), ("overwatch",), "Start or resume an Effort's Coordinator.", (P("slug", required=True), P("brief", flag="--brief"))),
    "stop": Action(("stop",), ("overwatch",), "Exit an Effort's Coordinator cleanly; its Effort stays for launch.", (P("slug", required=True),)),
    "pause": Action(("pause",), ("overwatch", "coordinator"), "Pause the whole system, or one Effort by its token.", (P("slug"),)),
    "resume": Action(("resume",), ("overwatch", "coordinator"), "End a pause, of the whole system or one Effort.", (P("slug"),)),
    "tell_coordinator": Action(("tell-coordinator",), ("overwatch",), "Send one Coordinator a message.", (P("slug", required=True), TEXT)),
    "broadcast": Action(("broadcast",), ("overwatch",), "Send every running Coordinator a message.", (TEXT,)),
    "force_close": Action(("force-close",), ("overwatch",), "Close a stuck Decision in any Effort without delivering anything.", (
        P("slug", "the Effort, or maintenance:<slug>", required=True), P("id", required=True), P("reason", flag="--reason", required=True))),
    "maintainer": Action(("maintainer",), ("overwatch",), "Make sure the Maintainer is running in its worktree, briefed."),
    "harness": Action(("harness",), ("overwatch",), "The Harness Agent: start <slug> <task>, audit, check, settle, or close <agent>.", (
        P("action", "start, audit, check, settle, or close", required=True), P("args", "start: [slug, task]; close: [agent]", type="list"))),
}


def schema(action: Action) -> dict:
    props = {p.name: prop(p) for p in action.params}
    if action.scope in ("effort", "lead"):
        props["effort"] = {"type": "string", "description": SCOPE_HELP}
    out = {"type": "object", "properties": props, "additionalProperties": False}
    if required := [p.name for p in action.params if p.required]:
        out["required"] = required
    return out


def prop(p: Param) -> dict:
    kind = {"list": {"type": "array", "items": {"type": "string"}},
            "pairs": {"type": "array", "items": {"type": "array", "items": {"type": "string"}, "minItems": 2, "maxItems": 2}}}.get(p.type, {"type": p.type})
    return {**kind, **({"description": p.help} if p.help else {})}


def scope(caller: dict, arguments: dict) -> str:
    """The Effort token the caller acts on: its own, except that the Maintainer and Overwatcher name one."""
    role, named = caller["role"], arguments.get("effort")
    if role == "coordinator":
        if named and named != caller["effort"]:
            raise Refused(f"a Coordinator acts only on its own Effort, {caller['effort']}")
        return caller["effort"]
    if role == "harness":
        return HARNESS_TOKEN
    if role == "architect":
        return ARCHITECT_TOKEN
    if role == "maintainer":
        if not named:
            raise Refused("the Maintainer names the Maintenance Effort it acts on: pass effort=<slug>")
        return named if named.startswith("maintenance:") else f"maintenance:{named}"
    if role == "overwatch":
        return named or ""
    raise Refused(f"a {role} has no Effort to act on")


def leads(caller: dict, target: dict | None, token: str, name: str) -> None:
    if caller["role"] == "overwatch" or name == "self":
        return
    if not target:
        raise Refused(f"no agent {name} on the bus")
    if target.get("lead") != caller["id"] and target.get("effort") != token:
        raise Refused(f"{name} is not an agent you lead")


def argv(action: Action, arguments: dict) -> list[str]:
    known = {p.name for p in action.params} | ({"effort"} if action.scope in ("effort", "lead") else set())
    if unknown := set(arguments) - known:
        raise TypeError(f"unknown arguments: {', '.join(sorted(unknown))}")
    if missing := [p.name for p in action.params if p.required and arguments.get(p.name) in (None, "", [])]:
        raise TypeError(f"missing: {', '.join(missing)}")
    words = list(action.command)
    for p in action.params:
        value = arguments.get(p.name)
        if value is None or value is False:
            continue
        if p.type == "boolean":
            words.append(p.flag)
        elif p.type == "pairs":
            for pair in value:
                words += [p.flag, *map(str, pair)]
        elif p.type == "list":
            for item in value:
                words += [p.flag, str(item)] if p.flag else [str(item)]
        else:
            words += [p.flag, str(value)] if p.flag else [str(value)]
    return words


def command(name: str, caller: dict, arguments: dict, lookup) -> tuple[list[str], dict]:
    """The coord argv and environment one tool call runs as its caller; refuses a role or target the caller may not act on."""
    action = ACTIONS[name]
    if caller["role"] not in action.roles:
        raise Refused(f"{name} is not for a {caller['role']}: it is for {', '.join(action.roles)}")
    arguments = dict(arguments)
    words, env = [], {}
    if action.scope in ("effort", "lead"):
        token = scope(caller, arguments)
        arguments.pop("effort", None)
        if action.scope == "lead":
            leads(caller, lookup(arguments.get(action.target)), token, arguments.get(action.target))
        if token:
            words = ["--effort", token]
        if caller["role"] == "coordinator":
            env["COORD_EFFORT"] = token
    if action.scope == "plan":
        if caller["role"] == "planner":
            own = caller["effort"].removeprefix("plan:")
            if arguments.get("slug") not in (None, own):
                raise Refused(f"a Planner acts only on its own Plan, {own}")
            arguments["slug"] = own
            env["COORD_PLAN"] = own
        elif not arguments.get("slug"):
            raise TypeError("missing: slug")
    return words + argv(action, arguments), env


def check(name: str, caller: dict | None, arguments: dict) -> str | None:
    """Refuse a call its caller may not make, as run would, without running it; returns the Effort token it acts on
    (None for a tool with no Effort), whose Journal records it should it outlast its answer (runs.py)."""
    if not caller or not caller.get("token"):
        raise Refused("every action tool call carries its agent's token")
    command(name, caller, arguments, lambda agent_id: bus.call("agent.get", id=agent_id) if agent_id else None)
    if ACTIONS[name].scope not in ("effort", "lead"):
        return None
    token = scope(caller, dict(arguments))
    # A token naming no page is refused here, before anything runs, so no tool makes a page by naming one (pages.py).
    bus.call("page.known", token=token)
    return token


def environment(record: dict, token: str, extra: dict) -> dict:
    env = {k: v for k, v in os.environ.items() if not k.startswith(("COORD_AGENT", "COORD_EFFORT", "COORD_PLAN", "HERDR_PANE", "HERDR_TAB", "HERDR_WORKSPACE"))}
    env.update(COORD_AGENT_ID=record["id"], COORD_AGENT_TOKEN=token, **extra)
    for key, field_ in (("HERDR_PANE_ID", "pane"), ("HERDR_TAB_ID", "tab"), ("HERDR_WORKSPACE_ID", "workspace")):
        if record.get(field_):
            env[key] = record[field_]
    return env


def execute(words: list[str], env: dict, timeout: float | None = TIMEOUT) -> subprocess.CompletedProcess:
    # The landed CLI in the main checkout, in its own process, so a long command never holds the bus; inside a run, one that
    # outlives a server restart (runs.process).
    return runs.process([sys.executable, "-c", "from coordinator.cli import main; main()", *words], MAIN, env, timeout)


def run(name: str, caller: dict | None, /, **arguments):
    """Run one action tool as its caller (the agent the bus server found by its token, with that token): returns the
    command's output, parsed when it is JSON, or raises Refused with what the command said."""
    # name and caller are positional only: a tool's own arguments include name (spawn, attach, work_start), which once
    # collided with them ("got multiple values for argument 'name'").
    if not caller or not caller.get("token"):
        raise Refused("every action tool call carries its agent's token")
    record = bus.call("agent.get", id=caller["id"]) or {"id": caller["id"]}
    words, extra = command(name, caller, arguments, lambda agent_id: bus.call("agent.get", id=agent_id) if agent_id else None)
    try:
        done = execute(words, environment(record, caller["token"], extra), UNTIMED.get(name, TIMEOUT))
    except subprocess.TimeoutExpired:
        # Killed mid-run, it may already have changed the bus or the machine: running it again blindly could do it twice.
        raise Refused(f"{name} for {caller['id']} took over {TIMEOUT} seconds and was killed; it may have partly run, "
                      "so check what it changed before running it again")
    return runs.result(done, f"coord {' '.join(words[:2])} failed")


# MCP tools that run in the web server outside the bus lock, like repair.TOOLS: name -> (description, schema, function).
TOOLS = {name: (action.help, schema(action), partial(run, name)) for name, action in ACTIONS.items()}
