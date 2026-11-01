# Design Document

The coordinator system's target design, owned by the Architect. It states what the system should be, who owns each part, and every known gap with the order that closes it safely. CLAUDE.md says how things work today; this says where they are going and why.

Areas not yet reviewed against this document are listed at the end; until they are, CLAUDE.md is the only account of them.

## Principles

- **Self-contained.** The system runs inside Herdr from this repo and is started by its own agents, never by macOS jobs, cron, or anything outside it. No system process starts code from a development checkout.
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

1. **Agent starts do not need the server (must land first).** Today `herdr.start_agent` runs in whatever process calls it, and a stale Throttle level refuses nothing, so with the server down agents still start unguarded. Every agent start must go through the web server and be refused when it is unreachable; only `coord start`, which brings the server up, and the Overwatcher's own restart are exempt. Until this lands, dropping the LaunchAgents would leave the Mac unguarded with spawns still possible.
2. **The web server in its own pane, and the Overwatcher's restart of it.** Watcher line, Stop hook command, and the pane on the bus. Lands before any job depends on the server staying up.
3. **The Throttle as a server job.** Keep the Throttle's pid lock while both run, so the server's Throttle waits while the LaunchAgent holds it and takes over when the LaunchAgent is gone; there is never a moment with no Throttle and never two.
4. **The Reaper as a server job, on the bus,** with reaping as a Lifecycle move and the one way to end a Session. Same overlap rule: the server's Reaper does not act while the LaunchAgent's runs.
5. **Drop both LaunchAgents from the Install Manifest,** which boots them out and removes their plists. Only after 1 to 4 are live and checked.
6. **The Architect is unreachable on the bus.** The Maintainer and Planners must reach the Architect directly (Plans to judge, design questions), and it them; today they go through the Overwatcher. Independent of 1 to 5.

## Not yet reviewed

Everything else in CLAUDE.md: roles and routing, Plans and Decisions, Landing and the Install Manifest, the Harness, Quality Reviews, Rotation. Each gets a section here as it is reviewed.
