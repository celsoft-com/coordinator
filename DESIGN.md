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
      reaper[Reaper *gap 4*]
    end
  end
  disk[(tmp/bus/state.json, History day files)]

  sean -- Remote Control --> ow & arch & coord & plan
  sean -- answers, Models, Pause --> page
  ow & arch & coord & plan & maint & workers -- MCP tools only --> mcp
  mcp --> bus
  page --> bus
  bus -- save every change --> disk
  throttle -- History fsync --> disk
  waker -- Wake-Up line, Dialog read --> herdr
  waker -- mirror of pane states --> bus
  reaper -- exit idle Session, Lifecycle reaped --> herdr
  throttle -- Hard Limit exit, Lifecycle throttled --> herdr
  bus -- agent.start, refused at Soft Limit or server down --> herdr
  ow -- restart server on server=down --> srvpane
  srvpane --- server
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
  arch <-. gap 6 .-> maint
  arch <-. gap 6 .-> plan
```

**Bus capabilities**

| For | Through | Capabilities |
|---|---|---|
| Every agent | MCP tools | `whoami`, `where`, `talks_to`, `send` (with `expect`), `inbox`, `ack`, `failures`, `failure.close`, `pause.show` |
| Overwatcher and leads | MCP repair tools | `agents_check`, `adopt`, `retire`, `settle`, `effort_check`, `worker_diff`; `instruct` (Overwatcher only) |
| Sean | Web Page | answers as `sean`, Models, Pause and Unpause, receipts |
| System processes | bus ops | identity and claim, Lifecycle and Slots, routing and `publish`, Failures and checks, launch facts and models, Throttle level and events, agent start |
| Server jobs | in process | Wake-Ups, Herdr mirror, Dialog reads, liveness, context and Rotation, status lines, Throttle, Reaper *(gap 4)* |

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
- **Fresh every time.** Every Architect start is a new Session briefed from the Design Document; no Architect Session is ever resumed, not after the Reaper, a stop, a crash, or a restart. `coord architect start` stops resuming, and restarts and Rotation never resume one.
- **Diagram debt (Plan bus-diagram).** A landed bus change (bus state, ops, routing, MCP tools, or server jobs) messages the Architect, naming its commits, and is recorded on the bus as debt shown on the Architect page until `architect save` or a confirmed no-change clears it. Which files count as the bus is one entry in `routing.FILE_RULES`, the same table Landing already routes by, never a second list. Not-built marks at Plan approval are optional; the update after Landing is required.
- **One queue of Architect work.** Plan reviews and diagram debt are both Architect work waiting on the bus; when no meeting holds the Slot, the same mechanism starts one fresh Architect for whatever waits. Debt never waits for Sean to hold a meeting.
- **Meetings (Plan architect-meetings, accepted 2026-11-01).** Sean starts one with a button on the Architect page; if a review holds the Slot, the button offers to interrupt it and the review goes back in the queue. An interrupted review saves or discards its DESIGN.md edits before it ends, and a meeting starts only on a clean DESIGN.md, since an unsaved edit blocks every Landing.
- **A review can become a meeting.** Mid-review, the Architect asks for a meeting through a bus MCP tool naming the architecture issue; the system types `/remote-control architect` into its pane (Session control, the existing path) and posts the issue as a Decision with a push to Sean. Same Session and Slot, so still one Architect. If Sean does not join within the quiet time, the review finishes or ends and the Decision stays open.
- **Ending uses the shared op.** The Architect's end-yourself tool and the Reaper (server-jobs gap 4) use the one way to end a Session; whichever lands first builds it. The quiet timeout is a registered server job.
- **Order.** One fresh Architect (Slot of one) first, then ending itself and the work queue, then the quiet timeout and the meeting button.
- **Nothing is lost by ending.** The Design Document is the Architect's only memory, so every Session starts from it and nothing rides on keeping one alive. What a meeting settles is written into it before the meeting ends.

## Server jobs (Maintenance Effort server-jobs)

Settled with Sean on 2026-11-01 (Architect page, q1).

**Behavior**

- The Throttle and the Reaper run inside the web server, not as macOS LaunchAgents.
- The Web Page's machine panel reads the Throttle's data exactly as the Throttle holds it, with no second copy or translation.
- When the web server is down, no agent can start, so a dead server cannot add load.
- The Overwatcher notices the web server is down and starts it again in its own Herdr pane.
- Accepted risk: while the web server is down, nothing samples memory or enforces the Hard Limit. Sean accepts this because the load came from the system starting agents, and a down server starts none.

**Design**

- **A job is a thread of the web server, never part of the waker loop.** The Throttle calls `ps` and Herdr and may take seconds to exit an agent; the waker must never wait on it, nor it on the waker. Each job owns its thread and its errors, and one job failing never stops another.
- **One registry of server jobs.** The web server starts every job from one list, so adding a job is one entry, and the Web Page's health box shows each job's last run from the bus.
- **The Throttle keeps its History files.** Day files in `tmp/throttle/history/` stay, fsynced per sample, because they must survive a crash of the server itself. The newest sample, the level, and events stay on the bus, where the panel reads them.
- **The Reaper reads the bus, not the machine.** It takes idle state from the bus's mirror of Herdr and each agent's role from its bus record, instead of calling Herdr, scanning process environments, or reading keep files. Which roles are never reaped is a rule in code, beside the Lifecycle.
- **Reaping is a Lifecycle move.** A reaped agent moves to `reaped` on the bus with why; the Reaper's own state (`~/.local/state/claude-reaper`) goes away.
- **One way to end a Session.** The Reaper, the Throttle's Hard Limit, `coord stop`, and `retire` end a Session through one operation (exit, wait, fall back, record the Lifecycle move), not three copies.
- **The web server runs in its own Herdr pane.** It is recorded on the bus like an agent's pane, so the Overwatcher always knows where to start it again; it is no longer a detached process.
- **Server down is detected in code.** The Overwatcher's Watcher prints `server=down` once per outage and its Stop hook names the exact command to run; the Overwatcher does not judge whether the server is up.

## Gaps and safe order

1. **Closed 2026-11-01: agent starts need the server.** Every start runs as the server op `agent.start` and is refused when the server is down; only the Throttle's forced restart of the Overwatcher starts outside it.
2. **Closed 2026-11-01: the web server runs in its own Herdr pane, and a down server is caught in code.**
3. **Closed 2026-11-01: the Throttle is a server job,** waiting on its pid lock while the LaunchAgent holds it, and a stale level refuses starts.
4. **The Reaper as a server job, on the bus,** with reaping as a Lifecycle move and the one way to end a Session. Same overlap rule: the server's Reaper does not act while the LaunchAgent's runs.
5. **Drop both LaunchAgents from the Install Manifest,** which boots them out and removes their plists. Only after 1 to 4 are live and checked.
6. **The Architect is unreachable on the bus.** The Maintainer and Planners must reach the Architect directly (Plans to judge, design questions), and it them; today they go through the Overwatcher. Worse for Planners: the bus cuts a Planner off from every agent until Sean approves or rejects its Plan (`routing.silent`), yet the Architect must judge the Plan before then. Target: from its start, the bus links every Planner to the Architect, so judging happens before approval, and nothing relays by hand. Independent of 1 to 5.
7. **Raw state ops.** `read`, `write`, `merge`, `append`, and `remove` let any system process change any part of bus state, so a rule an op enforces can be bypassed by writing the state directly. Each piece of state should change only through its own typed op. Not urgent; review before more state moves onto the bus.
8. **The diagram is kept current by hand.** Plan bus-diagram, accepted 2026-11-01, closes it: see "Diagram debt" under The Architect.

## Not yet reviewed

Everything else in CLAUDE.md: roles and routing, Plans and Decisions, Landing and the Install Manifest, the Harness, Quality Reviews, Rotation. Each gets a section here as it is reviewed.
