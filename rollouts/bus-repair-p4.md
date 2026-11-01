# Rollout Plan: bus-repair p4

Every agent action is a bus MCP tool, the Overwatcher can restart itself in place, and the Guard holds a Session to the tools only once the bus knows it has them. It lands after bus-repair listchanged, whose stream delivers the new tools to open Sessions by notice. The handed-off Planner fix of this piece already landed through bus-repair gap6 (`7b26e2e`) and is not in this branch.

## What it does to the live system

- **Bus MCP tools.** `tools/list` adds one tool per agent action (`actions.ACTIONS`: report_set, hold, decide, note, resolve, doing, spawn, tell, brief, choose, approve, plan_ask, plan_handoff, plan_answer, plan_tell, land, restart_overwatcher, architect_save, architect_start, architect_stop, and the rest), served from `busserver.LOCAL` beside the repair and Architect tools, so the tool list's hash changes and every open stream is sent `notifications/tools/list_changed`. A call is checked for role, Effort, and lead in the server, then runs the landed CLI from the main checkout as a child of the web server, with the caller's token, pane, and Effort; it holds no bus lock while it runs. LOCAL tools now get the caller's token in their caller record (repair and Architect tools ignore it).
- **Who is held to the tools.** As a stream opens, the server records the launch token it opened with on the agent (`agent.streamed`). The Guard refuses a Coordinator's, Planner's, or the Architect's `coord` command (other than a Watcher), naming the tool, only while `agent.tools` says its Session has the tools for certain: its agent's claimed current Session, `mcp` on its record, and streamed under its newest launch token. Every other Session, including every one connected before listchanged landed, keeps a single `coord` command until its next natural start. The Overwatcher is never refused the CLI.
- **Overwatcher restart.** `restart_overwatcher` (tool) and `coord restart-overwatcher` (CLI) start a detached process that waits up to 10 minutes for the Overwatcher's turn to end, ends its Session through `ending.end`, starts `claude ... --resume <its Session>` in its own pane with its Agent Table flags (`force`, past the Soft Limit), and briefs it through the bus; a failure is raised to it as a Failure. `adopt` on the Overwatcher points at it instead of at Sean.
- **Hook and message text.** The Stop hook's report reminders, the Decision hooks' resolve lines, Harness Tasks, Sean's web answers to a Harness Agent or the Architect, routed pieces, reaped and exited notes, and the unsaved-DESIGN.md refusals name `mcp__bus__*` tools; the Guard's refusal says a missing tool is a missed change notice to report to the lead, never a restart.
- **Docs.** CLAUDE.md, GLOSSARY.md, the overwatch and coordinate skills, and roles/maintainer.md, maintenance.md, planner.md, harness.md, architect.md name the tools by one rule (command words joined by underscores). FAILURES.md gains five entries.

## Live state migration

None: no state changes shape. `streamed` is a new field on an agent's bus record, written only as a stream opens after the web server restart; an agent without it keeps the CLI, which is how every agent is before then. planner-architect, which this piece was to settle, is already `stopped` (checked with `mcp__bus__where`).

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Nothing here starts or restarts an agent to deliver tools: open Sessions get them by notice, or keep the CLI.

1. **Land (Overwatcher).** `mise run coord -- --maintenance bus-repair land bus-repair-p4b`. The Overwatcher keeps the CLI, since the Guard never refuses it and its Session never streamed.
2. **Restart the web server so it serves the tools (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. Every open stream reconnects with its last event id, whose hash differs, and is sent list_changed.
3. **Check the tools are served (Maintainer).** `curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' http://127.0.0.1:8788/mcp | grep -o '"name": *"[a-z_.]*"' | wc -l` prints 82, and the same call without `wc` names `report_set`, `restart_overwatcher`, and `architect_save`. Unchecked against the live server.
4. **The Overwatcher's own bus connection (Overwatcher).** `restart-overwatcher` exists only once step 1 has landed it. Its Session started before .mcp.json existed, so it has no bus MCP connection: `mise run coord -- restart-overwatcher`, then end the turn. Once it is resumed in its own pane, call `mcp__bus__whoami`; it answers with `overwatch`. This restart is for config (.mcp.json), not for tools. If whoami does not answer, tell the Maintainer with `mise run coord -- send maintainer "<what failed>"`. Unchecked: it types into a live Herdr pane, which no test reaches.
5. **Check who is held to the tools (Maintainer).** For one running Session started after listchanged landed and one started before (`mcp__bus__where` lists them), ask each through `mcp__bus__send` to run `mise run coord -- report show` once: the newer one is refused, naming `mcp__bus__report_show`; the older one passes. Neither is restarted for this.
6. **Every other agent (nobody).** Landing's `files` change tells each running agent which briefs, skills, CLAUDE.md, and GLOSSARY.md to re-read; nothing restarts.
7. **Check (Maintainer).** From a Session started after listchanged, `mcp__bus__report_show` with `effort bus-repair` returns the Maintenance Effort's report (a tool runs as its caller); `mcp__bus__failures` shows nothing new; the Web Page still renders and its health box shows fresh Watchers.

## How it was tested without live state

- `mise run test` (606 tests), every test on a private bus with Herdr faked; `tests/conftest.py` isolates Effort folders and fails any test that would run an action's CLI as a process from the main checkout.
- `tests/test_actions.py`: role and scope refusals, lead checks, Planner and Architect scoping, argument to CLI word mapping, every tool's command parsed by the real CLI parser (`cli.parser`), a tool run as its caller, an end-to-end `hold` through the MCP endpoint run in process; the Guard naming the tool for a Coordinator and the Architect; a Session unknown to the bus, without `mcp`, not the current one, or never streamed keeps the CLI; a stream opened over HTTP with the launch token records it, and a new launch's token needs its own stream.
- `tests/test_restart.py`: the restart is queued detached without the Overwatcher's token, waits for idle, ends it through `ending.end`, resumes with `--resume <session>` and `force`, and briefs; a turn that never ends raises a Failure.
- `tests/test_architect_agent.py`, `tests/test_plans.py`, `tests/test_repair.py`: the Architect's and a Planner's Guard, and `adopt` naming `restart_overwatcher`.
- Live state was only read, with `mcp__bus__where`.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** In that worker's checkout, revert every commit of this piece, newest first: `git revert --no-edit $(git log --format=%H main --grep 'Plan bus-repair, piece p4' --since 2026-11-01 | tr '\n' ' ')`, then `mise run test`; check the list excludes `7b26e2e` (gap6) and listchanged's commits, which stay.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`; open streams are told the list changed back.
3. **State (nobody).** `streamed` fields left on agent records are read by nothing once reverted.
4. **Sessions (nobody).** The reverted Guard refuses no `coord` command, so every agent has the CLI again at once.
