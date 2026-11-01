# Rollout Plan: bus-repair p2

Agents reach the bus through its MCP tools only, every agent has them, and Sean's standing orders are written down.

## What it does to the live system

- **Project MCP server.** `.mcp.json` adds a `bus` server to every Session started in the main checkout (and its worktrees), approved by `enabledMcpjsonServers` and allowed by `permissions.allow` in `.claude/settings.json`; its `headersHelper` `.claude/hooks/bus-token` sends `COORD_AGENT_TOKEN`, else the token in `tmp/bus/agents/panes/<pane>.token` written for this Session's start, else no header.
- **Pane token files.** Every `identity.launch` with a pane now writes `tmp/bus/agents/panes/<pane>.token` (mode 600); the role hook does this for the Overwatcher, Coordinators, and Planners at each start, and records them with `mcp: true`.
- **Bus server.** `initialize` and `tools/list` no longer need a token; a `tools/call` without a known token is a 401 (it was a 401 for no token and an `isError` result for an unknown one), so Claude Code re-runs the helper.
- **Wake-up line.** Names only `mcp__bus__inbox`, never `coord inbox`, for every agent.
- **Spawned agents.** Their rules (`agents.AGENT_RULES`) add MCP only, a missing MCP tool is never Sean's, and the codebase-design skill; their settings file gains a `startup|resume` recall hook saying the same, and the compact recall includes the design line.
- **Docs.** CLAUDE.md, GLOSSARY.md, roles/maintainer.md, roles/maintenance.md, roles/harness.md, roles/planner.md, and the overwatch and coordinate skills carry the standing orders (bus first, Web Page second, Holds to control the flow, MCP only, a missing MCP tool is never Sean's, catch and repair unasked, behavior-only planning, a Planner for any request with no natural way, the Overwatcher does no design, the codebase-design convention).
- **Failure Record.** Nine entries dated 2026-11-01; four are marked pending bus-repair p3.
- **Maintainer rules.** It confirms each worker is working on its Task with `brief`, keeps `watch` running under Monitor while any worker runs, and runs only the Rollout Plan steps assigned to it; every Rollout Plan names one agent per step (the overwatch skill and roles/maintenance.md say so too).

## Live state migration

None: no bus state changes shape. New files appear under `tmp/bus/agents/panes/` as agents launch; agent records gain `mcp: true` at their next role-hook start. Nothing to dry-run.

## Bring-up after Landing (run from the main checkout)

The Overwatcher runs only the land command (`mise run coord -- --maintenance bus-repair land bus-repair-p2`); the Maintainer runs every step below, and no step is run by both.

1. **Bus server and waker (Maintainer).** The new MCP auth and wake line run in the web server process:
   `mise run coord -- web stop` then `mise run coord -- start`.
2. **Check the server (Maintainer).** `curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' http://127.0.0.1:8788/mcp` lists the tools without a token (the Maintainer runs this read-only check once; agents never call the endpoint).
3. **Find Sessions without the tools (Maintainer).** `mise run coord -- where` lists running agents and panes; for each pane, `herdr pane process-info --pane <pane>` shows its argv: one without `--mcp-config` that runs outside this repo has no tools until restarted. Coordinators, Planners, and spawned agents launched by `coord` already carry `--mcp-config`.
4. **Coordinators lacking it (Maintainer).** `mise run coord -- stop <slug>` then `mise run coord -- launch <slug>` (resumes the Session with `--mcp-config` and the project server).
5. **Planners lacking it (Maintainer).** Once idle, `mise run coord -- plan resume <slug>` after it exits, or leave it for its next resume.
6. **Roster agents and Maintenance or Harness workers lacking it (Maintainer).** `mise run coord -- [--maintenance <slug>|--harness] rotate <agent>` (a fresh Session through `start_in_pane`, with `--mcp-config` and the new rules and recall).
7. **The Maintainer (Maintainer).** Already launched with `--mcp-config`; it re-reads roles/maintainer.md when Landing tells it to. Its new start-up recall applies at its next rotate: `mise run coord -- rotate maintainer` when convenient.
8. **The Overwatcher (Maintainer asks the Overwatcher to be resumed; nobody else types in its pane).** It has no bus tools until its next start, since Claude Code loads `.mcp.json` only at start. It restarts with `/exit` then `claude --resume <its session>` in its own pane; no `coord` command restarts the Overwatcher in place today (reported to the Maintainer as a missing tool), so until then it keeps reading its Inbox with `coord inbox`. On that start the role hook writes its pane token and the helper sends it.
9. **Docs (nobody).** Landing already tells each running agent to re-read the briefs, skills, CLAUDE.md, and GLOSSARY.md that changed (`routing.FILE_RULES`); nothing more to type.
10. **Stale Heartbeat files (Maintainer).** Heartbeats are bus state (`heartbeats` in the bus, `heartbeat.py`), and nothing reads `tmp/heartbeats/` any more, so its files are stale leftovers: `rm -rf tmp/heartbeats`. CLAUDE.md and GLOSSARY.md already name the bus.
11. **Check (Maintainer).** For each restarted agent, `mise run coord -- where` shows `mcp: true` and a Session; send it a test message with `mise run coord -- send <agent> "bus check: read your inbox with mcp__bus__inbox"` and confirm its wake-up is acknowledged (`receipts` on the Web Page) and `mise run coord -- failures` shows nothing new.

## How it was tested without live state

- `mise run test`: every test runs on a private bus (`tests/conftest.py`), with Herdr calls faked.
- `tests/test_launch.py::test_every_role_in_the_agent_table_launches_with_the_bus_mcp_tools` launches every role in agents.toml through its real path (`launch`, `start_planner`, `start_in_pane`) and checks `--mcp-config` and `--allowedTools mcp__bus`, then checks `.mcp.json`, the settings, and that the role hook writes a pane token the bus accepts for the Overwatcher, a Coordinator, and a Planner.
- `tests/test_launch.py::test_the_headers_helper_gives_a_session_its_token` runs the helper as a process against a temp bus dir (`COORD_BUS_DIR`).
- `tests/test_identity.py` checks the MCP endpoint lists tools without a token and answers 401 to a tool call without a known one; `tests/test_wake.py` checks the wake line names only the MCP tool; `tests/test_skills.py` checks the codebase-design skill stays in install.toml.
- The helper's process-start lookup was run once by hand from a live Claude Session (read-only `ps`), finding its Claude ancestor.

## Rollback

1. **Code and docs.** From the main checkout, revert every commit of this piece, newest first: `git revert --no-edit 629487a~1..$(git log -1 --format=%H --grep 'Plan bus-repair, piece p2')`, then `mise run test` and `git push`.
2. **Server.** `mise run coord -- web stop` then `mise run coord -- start`.
3. **State.** `rm -rf tmp/bus/agents/panes` removes the pane tokens (nothing else reads them); `mcp: true` on agent records is harmless and is reset at each Session's next role-hook start.
4. **Sessions.** A Session started while `.mcp.json` was live keeps the project server until it exits; its tool calls fail once the files are reverted only if the pane token is removed, and it falls back to the CLI per the reverted docs.
