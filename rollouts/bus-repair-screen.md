# Rollout Plan: bus-repair, piece screen

Three bus repairs: a lead could not see a working agent's screen (Failure f8), the overwatch Watcher errored reading a working agent (Overwatcher message 436), and the Guard denied a `;` inside a quoted argument.

## What it does to the live system

- **`herdr.read` falls back.** When Herdr refuses a scrollback read with `agent_not_idle` (a working or blocked agent), it returns the visible screen instead; any other Herdr error still raises. Every caller benefits: `agents.brief` (both Watchers), `agents.handoff`, `coord read`.
- **New tool `screen`.** One row in `actions.ACTIONS`: `coord screen <agent>` and MCP `mcp__bus__screen`, roles coordinator, maintainer, overwatch, scope `lead` (the agent's lead, an agent of the caller's Effort, or the Overwatcher), exactly like `read`. It returns `{"agent", "status", "screen"}`: Herdr's state and the visible screen with any side panel removed; it never types.
- **Guard quote-aware.** `guard.shell_syntax` replaces the raw `[;&|`\n<>]|\$\(` regex in `keeps_cli`, the Overwatcher's check, and the Planner's and Architect's read-only checks: operators count only outside quotes; a backtick or `$(` counts outside single quotes; an unclosed quote counts. `WRITES` keeps only the `find -exec`/`--output` checks, now always paired with `shell_syntax`. The Coordinator's raw-`herdr` regex is unchanged.
- **Files.** `src/coordinator/herdr.py` (in `routing.BUS_FILES`, so Landing records Diagram Debt for the Architect), `actions.py`, `cli.py`, `.claude/hooks/guard.py`, `.claude/skills/coordinate/SKILL.md`, CLAUDE.md, FAILURES.md, tests. No bus op, bus state, or job changes.
- **Guards kept.** Nothing moved between processes; every check the old Guard regex made (`;`, `&`, `|`, backtick, newline, `<`, `>`, `$(`) is still made, now only outside the quotes that make it text.

## Live state migration

None: no state is read, written, or reshaped.

## How it was tested without live state

- `mise run test` in this worktree: 664 passed.
- [tests/test_herdr.py](../tests/test_herdr.py): a read refused with `agent_not_idle` returns the visible screen; any other Herdr error still raises; `coord screen` prints state and screen (Herdr stubbed).
- [tests/test_actions.py](../tests/test_actions.py): `shell_syntax` on twelve commands (quoted `;`, `|`, `&`, `>`, escaped quotes, single-quoted `$(` pass; bare operators, `$(` and backtick in double quotes, a newline, an unclosed quote are syntax); an Architect without the stream may run `resolve` with `;` in its quoted answer, but not a chained command; the `screen` tool's scope (lead, not lead, wrong role); the existing parser test runs `screen` through `cli.parser`.
- No code from this worktree ran against the main checkout's `tmp/`, the live bus, or Herdr.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-screen` and effort `maintenance:bus-repair`.
2. **Guard and skill (nobody).** Hooks apply at once; Landing's `files` change tells Coordinators to re-read the coordinate skill and CLAUDE.md.
3. **Restart the web server so the bus serves `screen` (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. Open Sessions holding the MCP stream get `notifications/tools/list_changed` and list `screen` with no restart; no agent is started, restarted, or resumed for it.
4. **Restart Watchers (Overwatcher, and each Coordinator for its own).** Landing's `files` change asks for it, since `herdr.py` changed; the Watcher process imports the new `herdr.read` only on restart.
5. **Check the tool is served (Maintainer).** `curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' http://127.0.0.1:8788/mcp | grep -o '"name": *"screen"'` prints one match.
6. **Check an open Session got it (Maintainer).** The Maintainer's own Session, if it holds a stream, lists `mcp__bus__screen`; call it on a working Maintenance Agent it leads and see the screen with `"status": "working"`. Unchecked against live Herdr: the fallback matches the error text Herdr printed in message 436 (`agent_not_idle, cannot read 200 lines while w2K:p1 is working`), so a different wording for a blocked agent would still raise; `coord read` keeps its own blocked check for that case.
7. **Check the Guard (Maintainer).** Ask the Architect, at its next meeting, to resolve with a `;` in its answer; or read `tmp/hooks/hook.log` after any such call for no denial.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch that the Overwatcher lands).** `git revert --no-edit <commits of maint/bus-repair-screen, newest first>`, then `mise run test`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`, so `screen` leaves every open Session's tool list by notice.
3. **State (nobody).** None to undo.
