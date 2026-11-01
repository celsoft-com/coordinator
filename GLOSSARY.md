# Coordinator

Claude sessions that lead Repo Agents in Herdr on Sean's behalf, answer routine prompts, and escalate Decisions to him. Every term below is written in Title Case wherever it appears, so the capitalization marks it as a standard term.

Logic over judgment: programmatic control is always more reliable than agents hand-checking, so anything rules can decide is enforced in code, and reasoning is kept for design, drafting, and judgment.

Each entry gives the official term, its accepted short name where one exists, a definition, and its code name.

## Agents

**Overwatch Agent** (short: Overwatcher):
The single session in the main checkout that runs Coordinator Agents and owns changes to this system through the Maintainer Agent.
_Code_: role `overwatch` in `tmp/hooks/<session>.role`; `Effort.overwatch()`; role file `roles/overwatch.md`
_Avoid_: Overwatch session, supervisor

**Maintainer Agent** (short: Maintainer):
A permanent kind of Coordinator Agent for the coordinator system's own work: it never builds changes itself, but starts a Maintenance Agent for each change or Plan piece, reviews its work and Rollout Plan, asks the Overwatch Agent to land it, brings the live system into place, owns whatever the change breaks until the system is back to 100 percent, and keeps each Maintenance Effort and the Failure Record current.
_Code_: roster name `maintainer`, role `maintainer`; `coord maintainer`; role file `roles/maintainer.md`
_Avoid_: maint agent, dev session

**Coordinator Agent** (short: Coordinator):
The session that runs one Effort, leading its Repo Agents and Review Agents and escalating to Sean.
_Code_: role `coordinator`, env `COORD_EFFORT`, Herdr name `coord-<slug>`; role file `roles/coordinator.md`
_Avoid_: coord session, lead

**Planning Agent** (short: Planner):
The Session Sean talks to directly through Remote Control to design one thing; it researches and writes a Plan and changes nothing else.
_Code_: role `planner`, env `COORD_PLAN`, Remote Control name `planner-<slug>`; `coord plan`; role file `roles/planner.md`
_Avoid_: designer, planning session

**Maintenance Agent**:
A fresh worker the Maintainer starts for one change or Plan piece of the coordinator system, in its own worktree, at most two at once; it builds the piece and its Rollout Plan without touching live state, and closes once the piece lands.
_Code_: role `maintenance` on a Maintenance Effort's Roster; `coord --maintenance <slug> spawn ... --role maintenance`; role file `roles/maintenance.md`; `cli.retire`
_Avoid_: worker agent, maintainer helper

**Harness Agent**:
A fresh worker the Overwatcher starts, one at a time in its own worktree, to add or change skills and config (everything under `harness/` and `install.toml`) or to write a full audit report; its work shows on the Harness page and closes once landed.
_Code_: role `harness`; `coord harness start|audit|close`, `coord --harness land`; role file `roles/harness.md`, checks `roles/harness-audit.md`; `harness.py`; the Harness page (`Effort.harness()`, `tmp/harness/`)
_Avoid_: config agent, skills agent

**Architect Agent** (short: Architect):
The agent Sean talks to directly about how the system should work; it owns the Design Document, defends the design against weaknesses, judges every Plan against it, pushes back, and never writes code.
_Code_: role `architect`, Roster name `architect` on the Architect page (`Effort.architect()`), Remote Control name `architect`; `coord architect start|meet|stop|save`; role file `roles/architect.md`; `architect.py`
_Avoid_: designer, design agent

**Repo Agent**:
An agent on an Effort's Roster that does the Effort's work in one repo checkout or worktree.
_Code_: Roster member with role `dev`; `coord spawn`, `coord attach`
_Avoid_: dev agent, worker

**Review Agent**:
An agent spawned beside a Repo Agent to review its work from one angle.
_Code_: Roster member with a non-`dev` role and a `lead`; `coord spawn --for`; role files `roles/review.md` and `roles/review-<angle>.md`
_Avoid_: Reviewer, reviewer agent

**Quality Agent**:
The agent that runs a Quality Review of a whole repo.
_Code_: `quality.py`; role file `roles/quality.md`
_Avoid_: quality reviewer

## Efforts

**Effort**:
One goal Sean has handed to a Coordinator Agent, with all of its state.
_Code_: `Effort`; `tmp/efforts/<slug>/`; `coord new`
_Avoid_: project, job

**Maintenance Effort**:
System work the Maintainer builds, one per system Plan (for example throttle or web-page); it keeps the same state as an Effort and has its own page in the Web Page's Maintenance section.
_Code_: `tmp/maintenance/<slug>/`; `Effort.maintenance`; `coord --maintenance <slug> report|hold|decide|note|resolve|journal`; opened by `plan route --to maintainer`
_Avoid_: system Effort, maintenance task

**Archetype**:
A committed template that seeds a new Effort's Orders, Policy, Precedents, and Lineup.
_Code_: `archetypes/<name>/`; `coord save-archetype`
_Avoid_: template, preset

**Orders**:
The Effort's goal, each agent's part, what done means, and its open questions.
_Code_: `orders.md`
_Avoid_: marching orders, plan

**Policy**:
The standing rules for what a Coordinator Agent may answer without Sean.
_Code_: `policy.md`

**Lineup**:
The agents an Archetype starts an Effort with.
_Code_: `lineup` in the Effort's bus state

**Roster**:
The agents an Effort currently leads, with each one's pane, checkout, role, and Session.
_Code_: `roster` in the Effort's bus state; `Effort.roster`, `enlist`, `discharge`
_Avoid_: team, agent list

**Task**:
What one agent on the Roster is working on right now.
_Code_: Roster `focus`; `coord label`
_Avoid_: focus, job

**Journal**:
The Effort's append-only log of everything its Coordinator Agent and Watchers did.
_Code_: `journal` in the Effort's bus state; `Effort.log`, `Effort.journal`

**Lessons**:
Effort-specific instructions a Coordinator Agent loads as its own CLAUDE.md.
_Code_: `tmp/efforts/<slug>/CLAUDE.md`; `lessons_file`

## Plans

**Plan**:
The behavior Sean wants from one change, kept as data: the problem, the outcomes he will observe, failure behavior, his constraints, non-goals, open questions, Plan Pieces, and Plan Lessons. It holds no design or implementation: the Architect Agent decides the design in the Design Document, and Coordinators and the Maintainer work out the implementation. A new Plan is handed off or routed only once the Architect Agent has accepted it as it stands.
_Code_: `tmp/plans/<slug>/plan.json`; `plans.py`, `plans.design_fields`; the Web Page's Plans section; the Plan gate in `plangate.py`, `plan.review`, `plan.gate`, MCP `plan_review`
_Avoid_: spec, design doc

**Design Document**:
The system's written target design, owned and edited only by the Architect Agent: layers, owners, roles and how they interact, and gaps with their safe order; every Architect Session rereads it at start.
_Code_: `DESIGN.md`; `architect.DESIGN`, `architect.recall`, `coord architect save`
_Avoid_: design doc, architecture doc, spec

**Plan Piece**:
One part of a Plan, stated as what it delivers rather than how: `system` for the Maintainer, or `repo` for a Coordinator as Orders.
_Code_: `pieces[]` in `plan.json`; `coord plan route`
_Avoid_: task, ticket

**Plan Handoff**:
The Planner passing an approved Plan to the Overwatcher, who routes its Plan Pieces; the Planner's Session then exits.
_Code_: `coord plan handoff`; prefix `PLAN>OW:`
_Avoid_: Handoff Note, which is a Session's own summary

**Plan Lesson**:
What executing a Plan taught, sent back to it by the Overwatcher.
_Code_: `lessons[]` in `plan.json`; `coord plan lesson`; prefix `OW>PLAN:`

## Decisions

**Decision**:
A question for Sean, with the background he needs to answer it from the Web Page, open until his answer is recorded and Resolved.
_Code_: item in the Effort's bus `pending`, id `q<N>`; `coord decide`, `note`, `resolve`
_Avoid_: pending item, question, ask

**Precedent**:
A past answer of Sean's that the Decision Gate may follow for a similar question.
_Code_: `precedents` in the Effort's bus state

**Decision Gate**:
The check that asks Jev whether a drafted reply may go out without Sean.
_Code_: `gate.py`
_Avoid_: gate, router

**Follow-Up**:
A side finding unrelated to an Effort's goal, kept per repo so it outlives the Effort.
_Code_: `issues` in the bus, per repo; `coord issue`; `issues.py`
_Avoid_: issue, side finding

**Status Report**:
A Coordinator Agent's (or the Maintainer's) account of an Effort at a milestone: state, results, and summary. Every Effort ends with a final one, done with its results or abandoned with why and what was left. No page is done while a Decision on it is open: a done report is refused, an abandoned one closes them, and no Decision is posted on a done or abandoned page. The Web Page shows it as labeled text beside the agents' Herdr states, never as a status chip; reports are for milestones and the end, and the Stop hook requires one when the last no longer matches.
_Code_: `reports` in the Effort's bus state; `coord report`; op `report.add` in `reports.py`
_Avoid_: report, status update

**Quality Review**:
A whole-repo review by a Quality Agent whose findings become Decisions on the Web Page.
_Code_: `tmp/quality-review.json` in the target repo; `coord quality`
_Avoid_: code review, audit

## Sessions

**Session**:
One Claude conversation running in a pane, known by its id.
_Code_: `agent_session.value`; Roster `session`
_Avoid_: conversation, transcript

**Dialog**:
A prompt that blocks an agent until answered: a question, a review, a permission, or a folder trust.
_Code_: `screen.dialog`, `kind`
_Avoid_: popup, prompt

**Handoff Note**:
An agent's own summary of where it stands, written before its Session ends so the next one can continue.
_Code_: `handoffs/<agent>-<stamp>.md`; `agents.handoff`
_Avoid_: handoff, summary

**Rotation**:
Replacing a long-running Session with a fresh one in the same pane, briefed from a Handoff Note.
_Code_: `coord rotate`
_Avoid_: restart, refresh

**Reaper**:
The web server job that exits any running agent's Session idle an hour at its prompt, leaving the pane at a shell, as the Lifecycle move to reaped; it reads only the bus.
_Code_: `reaper.py`, job `reaper` in `jobs.registry`; `lifecycle.NEVER_REAPED`; state `reaped`
_Avoid_: idle killer

**Reaped Agent**:
A Roster agent whose Session the Reaper ended; telling it anything resumes the Session first.
_Code_: watcher `status=reaped`; `cli.left`, `cli.revive`
_Avoid_: stopped agent, dead agent

**Outbox**:
Session control (such as a queued /exit or /model) held on the bus for the Session in a pane, typed by the web server's outbox job once that Session is at its prompt with no Dialog, and dropped once that Session has left the pane; messages go through the bus, never the Outbox.
_Code_: `outbox` in the bus; `outbox.py`, `outbox.queue`; job `outbox` in `jobs.registry`
_Avoid_: queue

## Running the system

**Agent Table**:
The committed table giving each Agent role its model, Remote Control on or off, and name pattern; every launch builds its flags from it.
_Code_: `agents.toml`; `launch.claude_args`
_Avoid_: agent config, model settings

**Launch Check**:
The check at every Session start or resume that the model and Remote Control state match the Agent Table, setting what is missing and exiting on a mismatch.
_Code_: `launch.check`; `launch` on the agent's bus record; `models` in the bus, `coord model`, the Web Page's Models view

**Throttle**:
The web server job that protects the Mac from overuse: it records History and acts at the Soft and Hard Limits.
_Code_: `throttle.py`, job `throttle` in `jobs.registry`; `coord throttle`
_Avoid_: monitor, governor

**Hard Limit**:
The memory level at which the Throttle exits agents on its own, one per sample, culprit first and the Overwatcher last, until memory is back under it.
_Code_: `[hard]` in `throttle.toml`; `limits.enforce`, `limits.order`; live, with `hard.dry_run` to make it report only

**Soft Limit**:
The earlier level, by memory, swap, disk, or load, at which no new agent starts and the Overwatcher pauses lower-priority work. Like the Hard Limit, each of its limits is a percentage of the Mac's own resources, a fixed amount, or both (the stricter wins).
_Code_: `[soft]` in `throttle.toml`

**Incident Report**:
The Throttle's account of one spell over the Hard Limit: the cause in plain words, what it exited or would have, and when memory recovered.
_Code_: `tmp/throttle/incidents/<time>.md`

**History**:
The Throttle's continuous, crash-safe record of machine and per-agent resource use.
_Code_: `tmp/throttle/history/<date>.jsonl`; `coord throttle timeline`
_Avoid_: metrics, logs

**Bus**:
The one authority on system state, held by the web server in memory and saved on every change; every other process reaches it through the server, or under its lock when no server runs.
_Code_: `bus.py`, `busserver.py`; `tmp/bus/state.json`; 127.0.0.1:8788; agents reach it only through its MCP tools (`mcp__bus__*`), from `--mcp-config` or the repo's `.mcp.json`, and every other agent action is one of those tools too (`actions.py`)
_Avoid_: database, store, message queue

**Agent ID**:
The name the bus knows an agent by from its launch on; its role and Effort never change, a new Session may claim it, and a Session it replaced never may again.
_Code_: `agents` in the bus; `registry.py`, `identity.py`; env `COORD_AGENT_ID`, `COORD_AGENT_TOKEN`; `coord where`, `coord whoami`
_Avoid_: agent name, handle

**Lifecycle**:
The bus's own record of what the system has done with an agent (setting up, starting, running, stopping, then stopped, exited, reaped, failed, released, or retired), kept apart from Herdr's view of its pane.
_Code_: `lifecycle` on the agent's bus record; `lifecycle.py`, `MOVES`; `agent.state`
_Avoid_: status, agent state

**Slot**:
A place only a set number of agents may hold at once: two Maintenance Agents, one Harness Agent, one Maintainer, one Architect; an agent that leaves its Lifecycle frees its place.
_Code_: `slots` in the bus; `lifecycle.CAPACITY`; `agent.request --slot`, `slot.show`; `setup.SLOTS`
_Avoid_: lock, quota

**Inbox**:
The messages waiting on the bus for one agent: changes routed to it by type and messages from the agents it talks to.
_Code_: `inbox` in the bus; `routing.py`; MCP `inbox`, `send`, `talks_to`, the only way agents reach it (`coord inbox`, `coord send`, `coord talks-to` are for Sean and the system's own processes)
_Avoid_: mailbox, queue

**Work Queue**:
A lead's pieces of work waiting on the bus, each word for word as routed, in priority order (quality, then the bus, then the Web Page, then the rest; new features wait while Sean's freeze holds), and each queued, held with a reason, running with its worker, landed, or closed with why when it ends without a land; a fresh Session and the Web Page read it there.
_Code_: `work` in the bus, id `k<N>`; `workqueue.py`; `coord work add|list|move|hold|start|close|note|freeze`; MCP `work_freeze`, `work_add`, `work_list`, `work_move`, `work_hold`, `work_start`, `work_close`, `work_note`
_Avoid_: backlog, todo list

**Wake-Up**:
The line the bus types into an agent's pane when its Inbox has unread messages; the agent must acknowledge it by reading the Inbox, or it is raised as a Failure.
_Code_: `BUS w<N>:` (`BUS w<N>: URGENT from ...` for an urgent message, which wakes a working agent too); `wake.py`; `wakes` in the bus; MCP `ack` and `inbox` for agents; `coord ack`, `coord wake` for Sean and the system
_Avoid_: nudge, ping

**Failure**:
Something the bus caught going wrong with an agent (a missed Wake-Up, an unasked exit, a failed setup or restart, a Session conflict, a usage limit) or an overdue reply; it goes to the right agent and stays open on the bus, repeated, until that agent closes it with what it did. The same kind about the same agent raised again while open counts on the open one, and many close in one call.
_Code_: `failures` in the bus, id `f<N>`; `failures.py`, `usage.py`; MCP `failures`, `failure.close` (one id, `ids` with ranges, or `agent` and `kind`), the only way agents reach them (`coord failures`, `coord failure-close` for Sean and the system); `send --expect`
_Avoid_: error, alert

**Watcher**:
A long-running loop that prints one line per event for a session to act on.
_Code_: `coord watch`, `coord overwatch`, `coord web follow`; `watch.py`
_Avoid_: monitor, poller

**Heartbeat**:
The timestamp each Watcher writes so the Stop hook can tell it is still running.
_Code_: `heartbeats` in the bus; `heartbeat.py`

**Hold**:
A named reason one Effort is waiting, such as missing protection or a design Sean has open; it keeps the Effort from reading as stalled until cleared.
_Code_: `hold` in the Effort's bus settings; `coord hold`, `coord hold --clear`
_Avoid_: wait, block

**Stalled Effort**:
An Effort not done or abandoned, without a Hold or a stop by Sean, that has been quiet for six hours; the Overwatcher pushes it toward done or abandoned.
_Code_: `Effort.progress`, `STALL_HOURS`; Watcher line `stalled=HOURS`

**Pause**:
Sean's signal that work is on hold, for the whole system or one Effort; it is bus state, and nothing paused (or stopped) is woken or routed to until resumed, and a whole-system pause also silences reminders to start Watchers.
_Code_: `system.paused` and an Effort's `paused` on the bus; `holds.py`; `coord pause [slug]`, `coord resume [slug]`

**Rollout Plan**:
The written plan, committed on a change's branch, for bringing it into the live system safely: what it does to the live system, how live state migrates (idempotent, dry-run on a copy), exact bring-up commands for every running agent and the Web Page, how it was tested without live state, and exact rollback commands; a docs-only change says so in one line.
_Code_: `rollouts/<slug>-<piece>.md`; role files `roles/maintainer.md`, `roles/maintenance.md`
_Avoid_: deploy plan, migration notes

**Repair Tool**:
One bus MCP tool (and `coord repair` command) that makes a repair the system would otherwise leave to someone working it out by hand: adopt, retire, settle, effort_check, page_remove (a page made by mistake), worker_diff, ready_check (a worker's own check before it reports ready to land, which freezes its worktree until its land runs), ready_clear (its lead lifting that freeze), ready_approve (its lead approving it to land at that head, which land reads), and agents_check to find what needs one.
_Code_: `repair.py`, `repair.TOOLS`; `coord repair <tool>`
_Avoid_: fix-up script, manual repair

**Failure Record**:
The Maintainer's log of every failure it caused or found, newest first, each with date, what broke, impact, root cause, fix, and the lasting change to a brief, skill, or tool that prevents it; distinct from a bus Failure.
_Code_: `FAILURES.md`
_Avoid_: incident log, postmortems

**Landing**:
Fast-forwarding the live main checkout to a worker's approved, tested branch, running the Install Manifest, pushing, telling every agent what changed, and retiring the worker: one record on the bus, run phase by phase by the committer and finished by the next web server if its process dies past its fast-forward.
_Code_: `coord land`; `landings.py` (`landings` in the bus, id `l<N>`, one record per Landing with its phase); the approval it lands from, `ready_approve`, `readiness.approval`
_Avoid_: deploy, merge

**Tool Contract**:
The committed list of tools the Overwatch Agent needs; while any is missing it may not work, and the Guard refuses its every tool call until a recheck finds them all. Nothing is installed for it.
_Code_: `tools.toml` (`[[tool]]`); `contract.py`; `guard.py contract`; `coord contract`
_Avoid_: prerequisites, dependency check

**Committed Exception**:
A skill, plugin, or kind of config the audit and reset leaves alone although the Install Manifest does not install it, written in the repo so allowing something is always a commit.
_Code_: `harness/exceptions.toml`; `drift.py`; `coord harness check|settle`
_Avoid_: allowlist, ignore list

**Diagram Debt**:
A landed bus change that the Design Document and its Mermaid diagram do not show as built yet; it is recorded on the bus as Architect Queue work, never a message to a running Architect Agent, and shown on its page until `architect save` or the Architect confirming no change is needed clears it.
_Code_: `diagram_debt` in the bus, id `d<N>`; `diagram.py`; `routing.BUS_FILES` (the one list of bus files, an entry in `FILE_RULES`); MCP `diagram_debt`, `diagram_clear`
_Avoid_: stale diagram, design drift

**Architect Queue**:
Architect work waiting on the bus (a Planner's message as the review of its Plan, a design question asked with `architect_ask`, and open Diagram Debt), each item run by one fresh Architect Agent without Remote Control when no meeting holds its Slot, so a meeting with Sean never gets queue work; any other message to the Architect is filed, starts nothing, and rides as context with the next run.
_Code_: `architect_queue` in the bus; `architect_queue.py`; job `architect` in `jobs.registry`; `architect.queue`, `architect.next`; MCP `architect_queue_drop` (Overwatcher only)
_Avoid_: review queue, backlog

**Install Manifest**:
The one file saying where every item this repo owns goes and how (its method and any reload), applied on every Landing; what it placed is recorded so drift is reported and dropped items are uninstalled.
_Code_: `install.toml`; `install.py`; `coord install`; `tmp/install/record.json`
_Avoid_: deploy config, setup script

**Web Page**:
Sean's phone page, served on the tailnet, showing every Effort's Status Report, Decisions, and Follow-Ups.
_Code_: `web.py`; `coord web`
_Avoid_: dashboard, site

**Pairing**:
Redeeming a one-time code for the cookie that lets a browser use the Web Page.
_Code_: `coord web pair`
