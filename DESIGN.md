# Design Document

The coordinator system's target design, owned by the Architect. It states what the system should be, who owns each part, and every known gap with the order that closes it safely. CLAUDE.md says how things work today; this says where they are going and why.

Areas not yet reviewed against this document are listed at the end; until they are, CLAUDE.md is the only account of them.

## Principles

- **Self-contained.** The system runs inside Herdr from this repo and is started by its own agents, never by macOS jobs, cron, or anything outside it. No system process starts code from a development checkout.
- **Everything through the server.** Every system action (starting, ending, and messaging agents, and every background job) runs in or through the web server, so a server that is down does nothing.
- **Logic over judgment.** Anything rules can decide is enforced in code; agents reason only about design, drafting, and judging answers.
- **One owner per piece of state.** The bus owns system state; nothing keeps a second copy that can disagree.
- **One way to do each thing.** A second path to the same effect is a defect, even when both work.
- **An agent starts with its Task.** Every launch delivers the brief and the Task as one opening message, and a launch without a Task is refused; a Task sent after the start is a race the agent can lose.
- **The system is the risk.** The danger to the Mac is the system starting too many agents, not Sean's own work, so the guard sits on agent starts.
- **Measured, not assumed.** Whatever matters (what Sean sees, what an agent was given, what work costs in tokens and time) is checked against what was meant, in code; sending something is never proof it arrived.
- **Tokens are the budget.** Sean's Claude usage is the system's scarcest resource; every Session, turn, and loaded file must earn its tokens.

## Quality and cost first (gap 17)

Settled with Sean on 2026-11-01, after a weekend of running gave too little progress, ran out his tokens, and left the Web Page too buggy to trust. Sean's order: page quality and performance, measured in tokens and time, come before everything else, the bus included; new features are frozen until the meter and the page truth check exist.

**Behavior**

- **Sean can trust the page.** What the Web Page shows matches the bus and Herdr; a mismatch is caught by the system before Sean sees it, and one he sees he reports with a tap.
- **Sean sees the cost of work.** Tokens and time per agent, per Work Queue item, and per Landing are on the page, slowest and costliest first.
- **The same budget lands more work.** Fewer Sessions per change, smaller Sessions, cheaper models where reasoning is mechanical, and no turns that do nothing.
- **Every agent gets all it was given.** An agent that started without its full role, Task, or recall is caught in code.

**Design**

- **Priority bands.** The Work Queue's bands become `quality` (this gap's work: the page, tokens, time), then `bus`, `web`, `other`. During the freeze `work.startable` refuses an `other` item, so the freeze is a rule, not a reminder.
- **The meter.** Each Session's token usage (input, output, cache read, cache write, from the usage its transcript already records) and wall time are read by the context loop that already reads transcripts, and summed on the bus per agent, per Work Queue item (through the item's worker), and per Landing phase. The Web Page's Performance view shows them; the Maintainer's standing loop takes the costliest or slowest item each time and makes it cheaper, measured before and after.
- **The page truth check.** A server job renders each view's state and checks every claim (each chip's two halves, Status Reports, Decisions, counts, Work Queue) against the bus and the mirror of Herdr; a mismatch is a Failure to the Maintainer and a `quality` Work Queue item. Every block has a "this is wrong" button that saves what the page showed and what the bus held at that moment and files it the same way.
- **Start-hook output fits.** All start-hook text (role files, recall, the Design Document) goes through the one splitter roles already use, under Claude Code's preview limit, and a test fails on any part over it; on 2026-11-01 the Architect's 43 KB DESIGN.md recall reached it as a 2 KB preview.
- **Small loaded context.** CLAUDE.md (113 KB on 2026-11-01, loaded into every Session in this repo every turn) becomes a short index of shared facts, about 10 KB; module detail lives in the code's docstrings and design in this document, read only by the agents that need them. A test caps its size, and role files get caps too.
- **Models by role.** Workers (Maintenance, Repo, Review, Harness, and Quality Agents) run on Sonnet in the Agent Table; the Sessions Sean talks to and the leads (Overwatcher, Coordinators, Planners, Maintainer, Architect) stay on Opus. Sean can still change any role from the Models view.
- **Fewer Sessions per change.** A small fix needs no Planner or Architect review: the Maintainer queues it directly. Diagram Debt is cleared by the Architect Queue in batches, never one Architect run per Landing.
- **No turns that do nothing.** A Failure reminder, acknowledgement, or close that needs no reasoning is settled in code; an agent is woken only for something it must decide or do.

## Roles as data, a rigid core (gap 18)

Settled with Sean on 2026-11-01. Sean: "we do need the core to be rigid in how agents are managed and how they communicate, but who can talk to whom and who can start agents, etc. may be too strict and it's choking the flow", and "No built-in overwatch or maintainer or architect, etc. We can define them dynamically as we see fit. We just provide that information to agents so they know what's available to them and when to use them, similar to how MCP tells agents what tools are available." Many of 2026-11-01's Failures were walls between roles (the Maintainer could not reach the Architect, a lead could not message its released worker, the Overwatcher could not tell an unapproved Planner) or relays (every Landing through the Overwatcher), each a Maintenance change to open.

**Behavior**

- **Roles are defined, not built in.** Sean and the agents define roles as they see fit; the Overwatcher, Maintainer, Architect, and the rest become ordinary definitions that can change, merge, or go.
- **Agents know what is available.** Every agent is told, at start, each role that exists, in one line of when to use it, the way MCP lists tools, and starts or messages what the work needs.
- **The flow is open.** Any agent may message any agent; an agent whose role lets it start agents starts what it needs within the Slots and the Throttle; a lead that approved a worker lands it without a relay.
- **The core stays rigid.** How agents are identified, started, ended, and talk is fixed and enforced in code.
- **Sean holds the keys.** Only Sean saves a role definition that grants a capability.

**Design**

- **The rigid core.** Agent identity and its Lifecycle, the bus as the only channel, one writer to main, a Landing only from an approved and tested head, Slots and the Throttle, and Sean's Pause. The core knows no role names.
- **Capabilities, not role names.** Every check in code asks whether the agent holds a capability: `start` (start agents), `approve` (approve a worker's head), `land` (land to main), `design` (edit and save the Design Document), `system` (act on any page and any agent), and the rest found as role-name checks are replaced. A check on a role name is a defect.
- **One role definition.** A role is one committed file, `roles/<name>.md`, with its data at the top (a one-line `when`, model, Remote Control and its name pattern, capacity as its Slot, reapable or not, capabilities) and its role text below. The Agent Table and today's role files merge into it; the start hooks keep injecting the text.
- **The catalog.** The start hooks give every agent one line per role (name, when, who may start it), short enough to cost little, through the same splitter as all start-hook text.
- **Who saves a role.** Any agent may propose or save a role granting no capability, through the committer's `role-save` change; one that grants or widens a capability is saved only by Sean from the Roles view, refused otherwise in code.
- **One built-in agent.** The Session Sean starts himself holds every capability and starts the rest; the code names it only as the root, never as the Overwatcher.
- **Routing is recorded, not refused.** `send` reaches any agent in its Lifecycle; the bus still records, wakes, and expects replies, and Sean's Pause still refuses. A rule limiting who talks to whom is added only when the meter shows chatter costs real tokens.

## Layers and owners

- **The web server** is the system's one long-running process: it holds the bus, serves the Web Page and the bus MCP endpoint, and runs every background job the system needs (the waker, the mirror of Herdr, status lines, the Throttle, the Reaper). Owner: the Maintainer.
- **The bus** is the one authority on system state, held in the web server's memory and saved on every change. Owner: the Maintainer.
- **Herdr** runs every agent in a pane and is the only source of a pane's state. The system reads it through the bus's mirror.
- **The Overwatcher** is Sean's Session; it keeps the system running, including the web server.
- **Agents** (Coordinators, Planners, the Maintainer and its workers, the Harness Agent, the Architect) each reach the bus only through its MCP tools.

## Bus diagram (target)

How the system should look once the gaps below are closed. The Architect redraws it whenever the bus design changes; items marked *(gap N)* are not built yet.

```mermaid
flowchart TB
  sean([Sean: Claude app, phone])
  subgraph herdr[Herdr panes]
    ow[Overwatcher]
    arch[Architect]
    coord[Coordinators]
    plan[Planners]
    maint[Maintainer]
    workers[Repo, Review, Maintenance, Harness, Quality Agents]
    srvpane[web server pane]
  end
  subgraph server[web server: one process]
    bus[(bus state in memory)]
    mcp[MCP endpoint :8788]
    page[Web Page :8787]
    subgraph jobs[server jobs, one thread each]
      waker[waker + mirror + failures + liveness + context]
      status[status lines]
      throttle[Throttle]
      reaper[Reaper]
      quiet[quiet meeting]
      aqueue[Architect Queue]
      outbox[Outbox]
    end
    committer[main committer: main.change, one at a time under the main lock]
  end
  disk[(tmp/bus/state.json, History day files)]

  sean -- Remote Control --> ow & arch & coord & plan
  sean -- answers, Models, Pause --> page
  ow & arch & coord & plan & maint & workers -- MCP tools only; each call checked against its tool's schema, never coerced --> mcp
  mcp --> bus
  mcp -- action tools: landed coord CLI run as the caller, outside the bus lock --> bus
  mcp -- long call: land at once, others after 40 s, answer a run id r<N>; still-running notes with its step every few minutes, overdue Failure past 20 min, never killed; result later as a run message and Journal entry --> bus
  mcp -- tools/list_changed on an open stream when the tool list changes --> herdr
  page --> bus
  bus -- save every change --> disk
  throttle -- History fsync --> disk
  waker -- Wake-Up line at the prompt; urgent from a lead also into a working agent; Dialog read; usage limit read --> herdr
  waker -- usage limit on screen: hold the agent, one Failure to its lead, cleared when the screen clears; a repeated Failure counts on the open one --> bus
  ow & maint & coord -- work_add, work_move, work_hold, work_close, work_note: the lead's Work Queue, piece text word for word; a note corrected by its number keeps what it said --> bus
  maint -- work_start: bus checks the item and the worker's name against Herdr's rule, then spawns its worker with the item text and notes as its Task --> bus
  waker -- mirror of pane states --> bus
  reaper -- exit idle Session, Lifecycle reaped --> herdr
  quiet -- end Architect meeting quiet 10 min, Lifecycle stopped --> herdr
  plan & maint & ow -- a Planner's send queues its Plan review; architect_ask queues a question; any other message is filed and rides with the next run --> bus
  aqueue -- next item, then Diagram Debt, when the Slot is free: fresh Architect with its Task, no Remote Control --> herdr
  ow -- architect_meet when Sean asks: the Start meeting path --> page
  ow -- architect_queue_drop: remove a waiting or filed item, its messages read as dropped, senders told --> bus
  outbox -- Session control at the prompt, for the Session it was queued for, else dropped --> herdr
  throttle -- Hard Limit exit, Lifecycle throttled --> herdr
  bus -- agent.start at the pane's prompt, refused at Soft Limit or server down; a pane Herdr closes within 10 s is started once more in a new pane; a failed start is Lifecycle failed, a start Failure to its lead, its setup undone --> herdr
  page -- Start meeting: interrupt review, back in queue, fresh Architect --> herdr
  arch -- architect_call_meeting: review becomes a meeting, Decision posted, Remote Control on --> bus
  arch -- plan_review: verdict on the Plan as it stands, kept with its digest --> bus
  plan & ow -- plan handoff, plan route: refused by the Plan gate unless the latest review accepts the Plan as it stands --> bus
  mcp -- land: the one fit-to-land judge, shared with ready_check; rebase, test the branch's own code, fast-forward, install; unowned DESIGN.md edits set aside first; refusal kind worker, busy, system, or unknown; one result shape --> committer
  mcp -- land refused as worker: ready mark and its approval cleared --> bus
  arch -- architect_save: commit DESIGN.md alone and push; clears only the Diagram Debt its run covered --> committer
  page -- Start meeting: unsaved DESIGN.md edits set aside as a diff --> committer
  ow -- architect_orphans: set aside or commit an absent Architect's edits --> committer
  committer -- the only writer to the live main checkout --> disk
  page -- Roles view save --> committer
  committer -- role changed: reread roles/role.md, routed by FILE_RULES --> bus
  maint -- ready_approve: approve worker at its ready head; land takes head and commits from it --> bus
  committer -- Landing record l<N>: one phase at a time, checked to retired; at server start one past fast-forwarded is finished, one before it refused as system --> bus
  ow -- restart server on server=down --> srvpane
  srvpane --- server
  server -- planned web restart: old server withdraws, then hands its listening socket to the new server; calls meanwhile wait in the kernel queue --> server
  srvpane -- web restart or stop: web.close refused while a Landing or main.change runs, then refuses new ones until exit --> server
```

**Who talks to whom** (enforced by the bus on every `send`)

```mermaid
flowchart LR
  sean([Sean via Web Page]) --> ow & coord & arch & harness
  ow[Overwatcher] <--> coord[Coordinator] <--> repo[Repo Agent] <--> review[Review Agent]
  ow <--> maint[Maintainer] <--> mw[Maintenance Agent]
  ow <--> harness[Harness Agent]
  ow <--> plan[Planner, after Plan handoff]
  ow <--> arch[Architect]
  arch <--> maint
  arch <-- from its start --> plan
  maint <--> plan
```

**Bus capabilities**

| For | Through | Capabilities |
|---|---|---|
| Every agent | MCP tools | `whoami`, `where`, `talks_to`, `send` (with `expect`, and `urgent` for a lead, its lead's lead, or the Overwatcher), `architect_ask` (the one way to ask the Architect a question), `inbox`, `ack`, `failures`, `failure.close` (one id, `ids` with ranges, or `agent` and `kind`), `pause.show`, `run_list` (its own long runs; every run for the Overwatcher); a changed tool list arrives by `tools/list_changed` without a restart; every call is checked against its tool's schema and refused naming each wrong argument, and free text is always one string |
| Every agent, by role | MCP action tools | every `coord` action as its own tool (`report_set`, `tell_overwatch`, ...), one row each in `actions.ACTIONS` naming roles and scope, run as the caller; `restart_overwatcher` for the Overwatcher |
| Leads | MCP Work Queue tools | `work_add`, `work_list`, `work_move`, `work_hold`, `work_start`, `work_close`, `work_note`; each lead changes only its own items, the Overwatcher any; `plan route` adds pieces and Landing marks them landed |
| Overwatcher and leads | MCP repair tools | `agents_check`, `adopt`, `retire` (a worker running a Work Queue item needs why, which closes the item), `settle`, `effort_check`, `worker_diff`; `ready_check` for a worker on its own worktree before it reports ready to land, refused naming each problem by the same judge as Landing's first phase; `instruct`, `architect_meet`, `architect_orphans`, and `architect_queue_drop` (Overwatcher only) |
| Architect | MCP tools | `diagram_debt`, `diagram_clear`, `architect_end`, `architect_call_meeting`, `plan_review` |
| Sean | Web Page | answers as `sean`, Models, Pause and Unpause, receipts, Start meeting (`architect.meeting`), Roles view editing `roles/<role>.md` |
| System processes | bus ops | identity and claim, Lifecycle and Slots, routing and `publish`, Failures and checks, launch facts and models, Throttle level and events, agent start |
| Server jobs | in process | Wake-Ups, Herdr mirror, Dialog reads, usage-limit holds, liveness, context and Rotation, status lines, Throttle, Reaper, quiet meeting, Architect Queue, Outbox |
| Changes to main | server op `main.change` | a Landing, an `architect save`, setting DESIGN.md edits aside, or a Roles view save, each in a process of its own holding the main lock, one at a time; a change waits for one already holding main up to its kind's wait, then is refused naming it |

## The Architect

Settled with Sean on 2026-11-01.

**Behavior**

- **One Architect, ever.** At most one Architect Session runs at a time, whether for a meeting with Sean or a Plan review.
- **Meetings.** Sean holds a meeting with the Architect; while it runs, nothing else gets the Architect, and Plan reviews wait.
- **Fresh each time.** Every Architect starts as a new Session with no memory but the Design Document.
- **Ends eagerly.** When the meeting's work is done, the Architect asks to end it; it ends when Sean says so (ok, bye, done) or does not answer for a while.
- **Only architecture.** The Architect designs, judges, and writes the Design Document. It does not track delivery, chase the Maintainer, relay messages, or order work; that is the Overwatcher's.

**Design**

- **One instance is a Slot.** `architect` is a Slot of one, like the Maintainer's, so a second Architect start is refused by the bus, not by judgment.
- **Plan reviews queue.** A Plan waiting for judgment waits on the bus; when no meeting holds the Slot, one Architect Session starts for it, judges it, and ends.
- **Ending is a tool, not a keystroke.** The Architect ends its own Session through a bus MCP tool that uses the one way to end a Session, recording why on its Lifecycle.
- **The silence timeout is in code.** A server job ends an Architect meeting left waiting on Sean past a set quiet time (default 10 minutes), shorter than the Reaper's hour.
- **Fresh every time.** Every Architect start is a new Session briefed from the Design Document; no Architect Session is ever resumed, not after the Reaper, a stop, a crash, or a restart. Restarts and Rotation never resume one, and `coord architect start <task>` only queues its Task on the Architect Queue, refusing a start with no Task.
- **Three ways to Sean, all one path.** Only Sean's Start meeting button, the Overwatcher's `architect_meet` when Sean asks for the Architect (the button's own code), and the Architect's `architect_call_meeting` open an Architect to Sean; every other start is a queue run without Remote Control.
- **Diagram debt (Plan bus-diagram).** A landed bus change (bus state, ops, routing, MCP tools, or server jobs) is recorded on the bus as debt naming its commits, Architect Queue work never messaged to a meeting, shown on the Architect page until `architect save` or a confirmed no-change clears it. Which files count as the bus is one entry in `routing.FILE_RULES`, the same table Landing already routes by, never a second list. Not-built marks at Plan approval are optional; the update after Landing is required. `architect save` clears only the debt its run covered (a debt run's own, else debt recorded before the run began); debt landed mid-run stays open for a run of its own (built 2026-11-01).
- **One queue of Architect work.** Plan reviews and diagram debt are both Architect work waiting on the bus; when no meeting holds the Slot, the same mechanism starts one fresh Architect for whatever waits. Debt never waits for Sean to hold a meeting.
- **Meetings (Plan architect-meetings, accepted 2026-11-01).** Sean starts one with a button on the Architect page; if a review holds the Slot, the button offers to interrupt it and the review goes back in the queue. An interrupted review saves or discards its DESIGN.md edits before it ends, and a meeting starts only on a clean DESIGN.md, since an unsaved edit blocks every Landing.
- **A review can become a meeting.** Mid-review, the Architect asks for a meeting through a bus MCP tool naming the architecture issue; the system types `/remote-control architect` into its pane (Session control, the existing path) and posts the issue as a Decision with a push to Sean. Same Session and Slot, so still one Architect. If Sean does not join within the quiet time, the review finishes or ends and the Decision stays open.
- **Ending uses the shared op.** The Architect's end-yourself tool uses the one way to end a Session, which landed with the Reaper job. The quiet timeout is a registered server job.
- **Order.** One fresh Architect (Slot of one) first, then ending itself and the work queue, then the quiet timeout and the meeting button.
- **Built so far.** One fresh Architect, a Slot of one never resumed, and ending itself through `architect_end`, refused while DESIGN.md has unsaved edits (2026-11-01). The quiet timeout is built as the `quiet-meeting` server job: an Architect idle at its prompt and silent 10 minutes is ended the same way, never with unsaved DESIGN.md edits and never during a Plan review (2026-11-01). The work queue is built as the Architect Queue (2026-11-01): a Planner's send to the Architect queues one review of its Plan, open Diagram Debt is one item built when asked, and the `architect` server job starts one fresh Architect with that item as its Task, Plan reviews oldest first, only when the Slot is free and nothing is paused; the Architect ends itself with `architect_end` once its item is done, and a debt run that leaves its debt open is raised to the Overwatcher once. A fresh start closes the last Architect's pane, so one pane is left. The meeting button is built (2026-11-01): Start meeting on the Architect page calls the bus op `architect.meeting` (web server only, refused while Sean's pause holds the page); during a review it offers to interrupt, puts the review back in the queue, holds the queue for up to 5 minutes, ends the review through the one way to end a Session, sets aside unsaved DESIGN.md edits as a diff and resets the file, then starts a fresh Architect with the meeting Task. Reviews that become meetings are built (2026-11-01): `architect_call_meeting` marks the running queue item a meeting, turns Remote Control on through the Outbox once the turn ends, and posts the issue as a Decision on the Architect page. The Plan gate is built (Plan architect, piece p4, 2026-11-01): the Architect records its verdict with `plan_review` (bus op `plan.review`, Architect or the system only), kept on the Plan's bus record with a digest of the Plan as judged; `plan handoff` and `plan route` are refused by the bus op `plan.gate` unless the latest review accepts the Plan as it stands, except Plans handed off before the gate, and an edit after acceptance needs a new review.
- **Sean is never opened to for done work (Sean, 2026-11-01).** "The architect should not be opened to me just to tell me something is done. That's the bus's job, to update status and let the web page reflect that." Diagram Debt, agents' design questions, and Plan reviews all run as Architect Queue items with no Remote Control and no chat report; their result reaches Sean only as bus state on the page (debt cleared, report, Decision). A meeting gets none of that work: every agent's message to the Architect and every Diagram Debt is an Architect Queue item, never woken into a meeting, and waits while a meeting holds the Slot (gap 14 closed 2026-11-01).
- **Only a question starts a run (ruled and built 2026-11-01).** A run is a fresh Session, so only work that needs the Architect starts one: a Plan review (a Planner's send, as now), open Diagram Debt, or a design question sent with its own tool, `architect_ask`, the one way to ask. Every other message to the Architect (a plain `send`, a receipt, a thank-you, a late reply after its run ended) is filed on the Architect Queue as `filed`: it never starts a run, shows on the Architect page, and rides as context with the next run that starts for real work. The tool, not the text, decides, so nothing rests on an agent remembering a flag or the bus judging wording. Built as the bus op `architect.ask` (message type `question`, which `send` refuses; `architect start` queues its Task the same way), one filed item per sender, moved to `rode` naming the run it joined; a reply from an agent the running Architect asked joins that run.
- **The Overwatcher can drop a queued item (ruled and built 2026-11-01).** `architect_queue_drop` (id and why), Overwatcher only, removes an item still waiting or filed, never a running one, debt, or an unknown id, and logs `queue-dropped` in the Architect page's Journal; one tool, not a hand edit of bus state. Built as the bus op `architect.queue_drop`: the item's messages are marked read as dropped so no Architect sees them, any reply their sender waits for is closed, and each agent that sent one is told.
- **Nothing is lost by ending.** The Design Document is the Architect's only memory, so every Session starts from it and nothing rides on keeping one alive. What a meeting settles is written into it before the meeting ends.

## Server jobs (Maintenance Effort server-jobs)

Settled with Sean on 2026-11-01 (Architect page, q1). Built the same day: gaps 1 to 5 are closed, and no macOS job of this system remains.

**Behavior**

- The Throttle and the Reaper run inside the web server, not as macOS LaunchAgents.
- The Web Page's machine panel reads the Throttle's data exactly as the Throttle holds it, with no second copy or translation.
- When the web server is down, no agent can start, so a dead server cannot add load.
- The Overwatcher notices the web server is down and starts it again in its own Herdr pane.
- Accepted risk: while the web server is down, nothing samples memory or enforces the Hard Limit. Sean accepts this because the load came from the system starting agents, and a down server starts none.

**Design**

- **A job is a thread of the web server, never part of the waker loop.** The Throttle calls `ps` and Herdr and may take seconds to exit an agent; the waker must never wait on it, nor it on the waker. Each job owns its thread and its errors, and one job failing never stops another.
- **One registry of server jobs.** The web server starts every job from one list, so adding a job is one entry, and the Web Page's health box shows each job's last run from the bus.
- **The Outbox is bus state with one typist (built 2026-11-01).** Session control held for a pane (`/exit`, `/model`, `/remote-control`) is queued on the bus for the Session then in that pane, and only the `outbox` server job types it, at the prompt with no Dialog; Watchers no longer flush it, and an entry whose Session has left the pane is dropped, never typed to the next one.
- **The Throttle keeps its History files.** Day files in `tmp/throttle/history/` stay, fsynced per sample, because they must survive a crash of the server itself. The newest sample, the level, and events stay on the bus, where the panel reads them.
- **The Reaper reads the bus, not the machine.** It takes idle state from the bus's mirror of Herdr and each agent's role from its bus record, instead of calling Herdr, scanning process environments, or reading keep files. Which roles are never reaped is a rule in code, beside the Lifecycle.
- **Reaping is a Lifecycle move.** A reaped agent moves to `reaped` on the bus with why; the Reaper's own state (`~/.local/state/claude-reaper`) goes away.
- **One way to end a Session.** The Reaper, the Throttle's Hard Limit, `coord stop`, and `retire` end a Session through one operation (exit, wait, fall back, record the Lifecycle move), not three copies.
- **The web server runs in its own Herdr pane.** It is recorded on the bus like an agent's pane, so the Overwatcher always knows where to start it again; it is no longer a detached process.
- **A planned restart is not an outage (built 2026-11-01).** The web server's lifecycle (start, stop, restart, serve) has one owner, `server.py`, with the restart order written once there; `web.py` keeps only the page. `web restart` keeps the bus port open across the gap: the stopping server stops accepting, withdraws (marks its record `stopping`, so no client is routed to it) before it hands its listening socket to the new one, and finishes the requests it took, so an MCP tool call made meanwhile waits and the new server answers it. Only the server holding the bus lock accepts, so the bus keeps one writer; a plain `web stop` hands nothing over. Each side keeps its reference to the socket until the other confirms it holds it, so the kernel never shuts a listener in flight. A restart never waits on the old server's exit, since nothing is routed to a withdrawn server, and reports done only once the new one answers a bus op. Watchers and clients ride out what is left of the gap rather than reporting it.
- **A restart never cuts a Landing (built 2026-11-01).** `web restart` and `web stop` first close the server's stop gate: refused, naming each, while a Landing run or a change to main is under way, and once closed every new one is refused as `busy` until that server exits; the check and the close share one lock, so nothing starts between them. `--wait` waits instead, a stop that fails before its signal reopens the gate, and `coord shutdown` leaves the server up rather than cut a Landing. A restart step in any role file is just `web restart`; no agent checks for live runs by hand.
- **Server down is detected in code.** The Overwatcher's Watcher prints `server=down` once per outage and its Stop hook names the exact command to run; the Overwatcher does not judge whether the server is up.

## Work Queue and urgent messages (Plan bus-repair, piece queue)

Built 2026-11-01, after a fresh Maintainer lost its queue and piece texts, which lived in a scratchpad no new Session could find.

- **A lead's work is bus state.** Each lead's pending pieces live on the bus, word for word as routed, owned by `workqueue.py` alone, so a fresh Session, the Web Page, and Landing all read the same list.
- **Order is a rule, not judgment.** Items sit in priority bands (quality, then bus, then Web Page, then other; quality added 2026-11-01, gap 17), Sean's standing order; a lead moves an item only within its band or by changing its priority.
- **One path from item to worker.** `work_start` checks the item on the bus, then spawns its worker with the item's text as its Task in one call, so the Task is never retyped and never arrives late. The Task is the item's text then every note added to it, each with its time and author (`workqueue.task`, built 2026-11-01), so nothing said about a piece after routing is lost or sent by hand.
- **The queue closes itself.** `plan route` adds each system piece and Landing marks the landed worker's item landed; no one updates it by hand.
- **Every item ends on record (built 2026-11-01).** An item is queued, held with a reason, running with its worker, landed, or closed with why; work that ends without a land is closed by `work_close`, or by `retire`, which refuses a worker still running an item unless given why and closes the item with it, so no item is left running for a worker that is gone.
- **A failed start leaves nothing behind (built 2026-11-01).** A `work_start` whose spawn fails leaves the item queued with a `start failed:` note.
- **A note is corrected, never lost (built 2026-11-01).** `work_note` with `replaces` corrects a note by its number and keeps what it said, so a Task never carries a wrong note and the record keeps both.
- **Urgent reaches a working agent.** Only an agent's lead, its lead's lead, the Overwatcher, or Sean may mark a send urgent; the waker types that Wake-Up into a working agent too, never into a Dialog, and allows longer before it counts as missed.

## Agent starts (Plan bus-repair, pieces launchtask, failed-start, and spawn-pane-loss)

Built 2026-11-01, after fresh workers asked for a Task that had not yet arrived, and a failed start held its Slot until someone retired it by hand.

- **A start waits for its pane.** Herdr starts an agent only at a shell prompt, so every start waits for its new pane's prompt (a fresh worktree's shell first builds its environment) before starting Claude.
- **A failed start settles itself.** A start that fails after setup moves the agent to `failed` with the reason, raises a `start` Failure to its lead, and undoes its setup (worktree and branch removed when they hold nothing of their own, else its bare pane closed), so its Slot is free and a retry needs no retire.
- **A lost pane gets one more start (built 2026-11-01).** A start watches its pane for `setup.STAY_SECONDS` (10); if Herdr closes it, the agent is started once more in a new pane in its checkout (`setup.repane`), and a second loss fails the start as above. `tell` and `checkin` resume an agent whose pane is gone the same way.
- **Only the Reaper records reaped.** An agent whose Claude left for any other reason is settled as `exited` (`cli.left`, `setup.settle_gone`), and the Watcher shows a gone pane as `status=exited pane=gone`, so a lost pane is never mistaken for an idle reap.
- **A name is checked before anything is made (built 2026-11-01).** Every start checks the agent's name against Herdr's rule (`effort.check_name`) before setup, since Herdr refuses a bad name only once the pane exists; `work_start` fits a long default name to Herdr's 32 characters.
- **One line back.** The failing call answers with that reason in one line, which the MCP tools return as is, so the caller never reads a traceback to learn why.

## Long tool calls (Plan bus-repair, piece land-async)

Built 2026-11-01, after `land` calls were cut off by Claude Code's 60-second MCP limit while the tests still ran.

- **No tool call outlives the client's cut.** Every tool the server runs outside the bus lock answers within 40 seconds; `land` answers at once, and any other still running then answers with a run id `r<N>`. Raising the client timeout is not relied on, since its budget is capped below a Landing's length.
- **The result is bus state.** A run is recorded on the bus (`runs`), and its end reaches the caller as a `run` message in its Inbox and, for an Effort's tool, a Journal entry, so no result rides on a held connection.
- **One run per key.** A second `land` of the same worker while one runs is refused naming the run, never started twice.
- **A restart loses nothing silently.** A run still marked running when the server starts again is marked lost and its caller told.
- **A run is never silent (built 2026-11-01, piece run-progress).** A run still going after 2 minutes, and every 5 after, tells its caller it is still running and the step its command last reported on the bus; past 20 minutes it is marked overdue and raised to its caller as a Failure naming that step.
- **Overdue is never killed.** A Landing stopped midway could leave main half landed, so an overdue run keeps going, its result still comes, and the same call stays refused until it ends.
- **Runs are readable.** `run_list` lists runs (id, tool, key, caller, state, last step, age), an agent's own or every one for the Overwatcher; a planned web restart is refused by the stop gate while a Landing runs, since a restart marks a running run lost.

## Usage limits and Failures (Plan bus-repair, piece usage-limit)

Built 2026-11-01, after the account's usage limit froze every Session for 38 minutes and the waker raised 55 Failures for it.

- **A usage limit is a hold, not silence.** The waker reads each live agent's screen at most every 30 seconds; Claude's limit on it holds the agent on the bus, drops its pending Wake-Up, and raises one `usage-limit` Failure to its lead naming the reset time.
- **One rule for unreachable.** Sean's hold and a usage limit are the same check (`holds.unreachable`), so a held agent gets no Wake-Ups, missed-wake or silent Failures, reminders, Dialog reads, or Rotation, while messages still reach its Inbox.
- **The hold clears itself.** Once the screen no longer shows the limit, the hold clears, the bus closes its Failure, and the clearing counts as a sign of life.
- **One cause is one Failure.** The same kind about the same agent to the same agent, raised while one is open, counts on that one with no new message.
- **Many close at once.** `failure.close` takes one id, `ids` with ranges, or `agent` and `kind`, closing each the caller may and naming each it may not.

## Status Reports and Decisions

Accepted 2026-11-01 from Sean, via the Maintainer: "I have a lot of items in the web page marked Complete but that still have questions open. That's a system design flaw that needs to be impossible." Built 2026-11-01 (gap 11 closed): `report.add` and `decision.add` in `reports.py` hold the check under the bus lock.

- **One invariant, in the bus.** No page (Effort, Maintenance Effort, Harness, Architect) has a done report and an open Decision at once; the report and decide ops share one check, never each caller.
- **Both orders are guarded.** A done report is refused while a Decision on the page is open, naming them; a new Decision is refused on a page whose latest report is done or abandoned, until a working report reopens it.
- **Abandoning closes its Decisions.** An abandoned report closes every open Decision on the page in the same op, each recorded with the abandon reason in the Journal and the report, so nothing is dropped silently and no question about dropped work reaches Sean.
- **Caught after the fact by the repair tool.** `effort_check` reports any done or abandoned page with an open Decision and its fix, so state from before the rule is found the same way as any later drift.
- **A done page shows what it rests on.** Beside a done or abandoned state, the page lists what was landed and reported, then anything still open (Decisions, a Hold, Failures, unlanded system pieces, a Plan not marked done), as text beside the chip, never part of it.

## Roles

Settled with Sean on 2026-11-01. All built 2026-11-01 (gaps 12 and 13 closed).

**Behavior**

- **Every agent knows its role from the start.** Each kind of agent has one role file, and the agent is given it at every start, resume, and compaction, never later by message.
- **Convention over configuration.** The role file is `roles/<role>.md`, named for the role's row in the Agent Table; nothing names it anywhere else.
- **Sean tunes roles himself.** The Web Page has a Roles view where Sean edits and saves any role file; a save lands on main at once.
- **Agents hear their role changed.** When a role file changes, every running agent of that role is told through the bus that its role was updated and to reread it.

**Design**

- **One file per role, enforced.** A test fails when any Agent Table row has no `roles/<role>.md`. Review Agents have `roles/review.md` for what every Review Agent is, plus `roles/review-<angle>.md` for their angle (code-quality, security), both found by name. Built 2026-11-01 (Plan roles, piece A): the files exist and `tests/test_roles.py` keeps them. The old `coordinate` and `overwatch` skills and review briefs were deleted 2026-11-01 (piece C).
- **The hook injects it.** The start hook puts the role file's text into context and names its path, at start, resume, and compaction alike, so no agent can skip it and each knows where to reread it; this is the one way an agent gets its role. Built 2026-11-01 (Plan roles, piece B): every agent's start hooks print its role files (`roles/<row>.md`, plus `roles/review-<angle>.md` for a Review Agent) in up to six ordered parts under Claude Code's hook preview size, found from its Roster role through the Agent Table (`launch.role_of`).
- **Briefs carry only the Task.** The opening message is the Task; a role sent as a brief, or a skill an agent must choose to load as its role (`coordinate`, `overwatch`), is a second way and goes away, folded into `roles/coordinator.md` and `roles/overwatch.md`. Built 2026-11-01 (Plan roles, piece C): every launch's opening message is its Task alone, `--brief` is gone, those skills and the old review briefs are deleted, and recall skips a Roster brief whose file is gone.
- **CLAUDE.md holds shared facts only.** What belongs to one role moves into its role file, so each agent reads what it is for first. Built 2026-11-01 (piece E).
- **The Roles view saves through the committer (built 2026-11-01, piece D).** A save is the committer's `role-save` change: that file alone, committed and pushed, refused unless unchanged since Sean opened it, then published as a `files` change.
- **A role change is a routed change.** Saving a role file publishes a `files` change; `routing.FILE_RULES` sends it to every running agent of that role, the same routing a Landing uses, never a second notifier. Each role file routes to exactly the role in its name (built 2026-11-01, kept by a test); the rules for the deleted skills and review briefs went with them (piece C). A Roles view save publishes it (piece D).
- **One committer for main (built 2026-11-01).** Every change to the live main checkout (Landing's fast-forward, `architect save`, setting DESIGN.md edits aside, and a role save from the Web Page) runs through one server op, `main.change`, one at a time, so two writers never race on main. Each change runs in a process of its own, so a web restart never stops one halfway, and only that process takes the main lock, which the kernel drops if it dies; with the server down nothing changes main.
- **No absent Architect blocks a Landing.** DESIGN.md edits that no Architect owns (none in its Lifecycle or running) are set aside as a diff, logged on the Architect page, before a Landing; while an Architect runs they are its own and the Landing is refused naming them. The Overwatcher handles such edits by hand with `architect_orphans`.

## Landing

Accepted 2026-11-01 from the Maintainer's design review of Landing (10 Landing failures that day); refusal kinds, one result shape, the one judge, approval on the bus, and the Landing record all built 2026-11-01 (gap 16 closed).

- **One judge of fit to land (built 2026-11-01).** One check, `candidate.check`, decides whether a worker's branch may land (a linked worktree, clean, on its branch, not mid-operation, has commits, on top of main, role rules such as the Harness Agent's allowed paths); `ready_check` holds every rule and Landing's first phase all but the last two, since it rebases, so no rule lives in the CLI or in two places.
- **Approval is bus state (built 2026-11-01).** The worker's lead approves it at a head with the repair tool `ready_approve` (op `agent.approve`), refused unless the bus already marks the worker ready at that same head; the approval records the head and its commits past main inside the ready mark. Only the lead approves (the Maintainer for a Maintenance Agent, the Overwatcher for a Harness Agent), never the worker.
- **Approval lasts only as long as the ready mark (built 2026-11-01).** It lives inside the mark, so anything that clears the mark (`ready_clear`, a land refused for the worker's own fault) clears the approval with it, and a moved worktree can never land on an old approval.
- **Land reads the approval (built 2026-11-01).** `land(worker)` takes its head and commits from the bus approval and is refused as `system` without one; a head given by the caller must equal it, and a branch moved past it is refused as `worker`. The rebase map pairs the recorded commits, never a list pasted in chat.
- **The Overwatcher still lands.** It decides when and in what order workers land and checks the live system first (the stop gate keeps a restart off a running Landing); it never relays a head.
- **One Landing record (built 2026-11-01).** Each Landing is one record on the bus (`landings`, id `l<N>`: worker, approved head, phase, result), owned by the committer, which runs every phase in its own process: `checked`, `rebased`, `tested`, `fast-forwarded`, `installed`, `pushed`, `told`, `retired`. Each phase is idempotent and recorded before the next starts.
- **Main is held only while main changes.** The main lock is held from `checked` through `pushed`; telling and retiring run after it, in the same process, under the same record.
- **"Main is clean" is the first phase's.** Inside the hold, `checked` sets aside DESIGN.md edits no Architect owns (the same set-aside as everywhere) or refuses edits an Architect owns, so the check and the act are one hold.
- **A restart finishes what it can.** A server that starts finds an unfinished Landing: one past `fast-forwarded` is finished from its phase (told, Work Queue item landed, worker retired, Journal), since main already moved; one before it whose process is gone ended with main untouched and is refused as `system`. `--since` is gone. A second Landing for a worker is refused while one is unfinished, and a caller whose reply was lost waits on the record.
- **A refusal says whose fault (built 2026-11-01).** Every refusal carries a kind: `worker` (worktree, conflicts, tests, head moved) clears the ready mark and its approval; `busy` (main held by another change), `system` (the live system or anything outside the branch), and `unknown` (a reply lost on the way back) keep them so a retry needs nothing from the worker. The kind leads the refusal's text as `[<kind>]`, so it crosses the committer, the bus, the CLI, and the run message unchanged (`system.LandError`).
- **One result shape (built 2026-11-01).** A Landing's result always carries the approved head, the landed head, main's head it went onto, and every commit as old and new hash with its subject (old equals new when nothing moved; new is none for a commit main already had), so callers match one way.
- **The run is the caller's view.** The `land` tool still answers with a run; the run's step is the Landing's phase and its result the Landing's result, never a second record of progress.

## Gaps and safe order

1. **Closed 2026-11-01: agent starts need the server.** Every start runs as the server op `agent.start` and is refused when the server is down; only the Throttle's forced restart of the Overwatcher starts outside it.
2. **Closed 2026-11-01: the web server runs in its own Herdr pane, and a down server is caught in code.**
3. **Closed 2026-11-01: the Throttle is a server job,** waiting on its pid lock while the LaunchAgent holds it, and a stale level refuses starts.
4. **Closed 2026-11-01: the Reaper is a server job reading only the bus,** reaping is a Lifecycle move, and stop, retire, the Throttle, and the Reaper share one way to end a Session. It now reaps only the system's own agents; Sean's own Sessions are his, as with the Throttle.
5. **Closed 2026-11-01: both LaunchAgents are dropped;** the web server's jobs are the only Throttle and Reaper.
6. **Closed 2026-11-01: the Architect, the Maintainer, and every Planner reach each other on the bus,** a Planner from its start, before approval; nothing relays through the Overwatcher.
7. **Raw state ops.** `read`, `write`, `merge`, `append`, and `remove` let any system process change any part of bus state, so a rule an op enforces can be bypassed by writing the state directly. Each piece of state should change only through its own typed op. Not urgent; review before more state moves onto the bus.
8. **Closed 2026-11-01: a landed bus change tells the Architect and records Diagram Debt** until `architect save` or `diagram_clear` clears it.
9. **Closed 2026-11-01: changed tools reach open Sessions without a restart.** The MCP endpoint declares `tools.listChanged` and holds one stream per Session; each stream sends `notifications/tools/list_changed` when the served tool list's hash changes, including after a web server restart, so a bring-up never starts or restarts an agent for tools. A Session that connected before this, or whose stream gave up, gets new tools at its next start.
10. **Closed 2026-11-01: every agent action is a bus MCP tool** (Plan bus-repair, piece p4). Each tool is one row in `actions.ACTIONS` and runs the landed CLI as its caller, so the CLI's own checks are the only checks, never a second copy. The Guard refuses the `coord` CLI only to a Session the bus shows streaming under its newest launch token, so no agent is ever locked out of every action.
11. **Closed 2026-11-01: no page shows done with Decisions open.** The report and decide ops share one check under the bus lock, abandon closes its Decisions, and `effort_check` finds pages from before the rule.
12. **Closed 2026-11-01: every agent starts with its role.** Role files with their routing, the start hooks injecting them, Task-only briefs, the Roles view saving through the committer and publishing the change, and CLAUDE.md slimmed to shared facts.
13. **Closed 2026-11-01: one writer to main.** Landing, `architect save`, and setting DESIGN.md edits aside all run as the server op `main.change`, one at a time under the main lock; the Roles view's save joins it as one more kind of change.

14. **Closed 2026-11-01: Architect work never reaches meetings.** Every agent's message to the Architect and every Diagram Debt is an Architect Queue item, run by a fresh Architect without Remote Control; `architect start` only queues a Task, and only Sean's button, the Overwatcher's `architect_meet`, and `architect_call_meeting` open an Architect to Sean.
15. **Closed 2026-11-01: only a question starts an Architect run.** `architect_ask` and filing landed together, with the briefs and the overwatch skill naming `architect_ask`; `architect_queue_drop` landed after, on its own.
16. **Closed 2026-11-01: a Landing has one owner.** In order: the one fit-to-land judge, approval on the bus read by `land`, then the Landing record, run phase by phase by the committer and finished by the next server past its fast-forward, which retired `--since`.

17. **Open: quality and cost first** (section above), ahead of every other gap and all other work, with new features frozen until steps 1 to 4 land. Safe order: (1) the `quality` band and the freeze in `work.startable`, so the rest is ordered by rule; (2) start-hook output through the one splitter, and workers to Sonnet in the Agent Table, both small and safe while agents run; (3) the page truth check and the "this is wrong" button, first of all real work since Sean cannot tell what is going on without a page he trusts; (4) the meter, built beside step 3 in the second Maintenance Slot, so every later step is measured before and after; (5) CLAUDE.md slimmed to an index, after the meter so its saving shows; (6) fewer Sessions per change and no turns that do nothing, each judged by the meter. Each step lands alone; none needs a restart of running agents beyond the usual Landing notice.
18. **Open: roles as data, a rigid core** (section above), started now beside gap 17 by Sean's choice, its pieces in the same `quality` band; gap 17's page truth check stays the first piece started. Safe order: (1) open the flow: `send` to any agent in its Lifecycle, and a lead lands the worker it approved, with no relay, since both remove walls at once and touch no role data; (2) capabilities on the bus, granted from today's Agent Table rows, with checks still by role name, so nothing changes in behavior; (3) swap each role-name check for its capability check one area at a time (Guard, routing, Slots, Reaper, Landing approval, page kinds, Architect Queue), each landing alone; (4) the role definition file, merging the Agent Table and role files, read by every launch; (5) the catalog in the start hooks; (6) the Roles view and `role-save` refusing a capability grant from anyone but Sean, then agents may save roles; (7) the root replaces the built-in Overwatcher name. Steps 2 to 4 must land before 6, so no definition can grant what the code does not yet check.

## Not yet reviewed

Everything else in CLAUDE.md: routing, Plans and Decisions, the Install Manifest, the Harness, Quality Reviews, Rotation. Each gets a section here as it is reviewed.
