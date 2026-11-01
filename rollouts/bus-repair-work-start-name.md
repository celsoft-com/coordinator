# Rollout Plan: bus-repair, piece work-start-name

Every agent name is checked against Herdr's rule before anything is set up, work start's default name is fitted to it, and a tool argument called `name` works through MCP (FAILURES.md, 2026-11-01, k47).

## What it does to the live system

- **[effort.py](../src/coordinator/effort.py):** `NAME_LIMIT` (32) and `NAME_RULE`; `check_name(name)` refuses a name breaking Herdr's rule (a lowercase letter first, then lowercase letters, digits, `-` or `_`, 1 to 32 characters), naming the limit and the length given and saying to pass a name that fits; `fitted_name(*parts)` joins parts as `agent_name` does but, when over 32, keeps a 27-character prefix and adds `-` and four hex digits of a SHA-1 of the whole, so two long names sharing a prefix differ. `agent_name` is unchanged, so no existing Agent ID changes.
- **[setup.py](../src/coordinator/setup.py):** `space` and `tab` call `check_name` first, before `settle_gone`, `agent.request`, or any Herdr call. Every start goes through one of them: `spawn` (so `work start`, `harness start` and `audit`, `maintainer`, `architect.start`), `launch`/`new`, and `plan new`/`resume`. `cli.cmd_attach` checks before it renames the pane.
- **[cli.py](../src/coordinator/cli.py):** `work start`'s Maintenance default name is `workqueue.worker_name`, `<slug>-<piece>` through `fitted_name`; an explicit `name` overrides it as before.
- **[workqueue.py](../src/coordinator/workqueue.py):** `worker_name(token, piece)` (None for a non-Maintenance Effort) and `work.add` returning `warning` when the unfitted default is over 32, naming the fitted name and `work start`'s `name`.
- **[actions.py](../src/coordinator/actions.py), [repair.py](../src/coordinator/repair.py):** `run(name, caller, /, **arguments)`: positional only, so a tool argument `name` (`spawn`, `attach`, `save_archetype`, `work_start`) no longer collides. `work_add` and `work_start` descriptions name the limit.
- **Callers that change:** a start with a name Herdr would refuse is now refused at once with nothing set up (before: a failed agent, a Failure, and an undone worktree). k47's default, `bus-repair-restart-waits-for-land`, now starts as `bus-repair-restart-waits-fo-c9de`.
- **Diagram Debt:** workqueue.py and repair.py are bus files (`routing.BUS_FILES`), so this land records a debt.
- **Docs:** CLAUDE.md (Lifecycle and setup, Work Queue bullets), FAILURES.md.

## Guards kept

Not a moved job; every check `spawn`, `setup.space`, `setup.tab`, `attach`, and `actions.run` made still runs, after the new name check.

## Live state migration

None: no bus state changes shape. k47, if still queued, starts with the fitted default or a `name`.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Approve (Maintainer, needs `mcp__bus__ready_approve`).** `mcp__bus__ready_approve` with agent `bus-repair-work-start-name` and `head` the head the ready-to-land names.
2. **Land (Overwatcher, needs `mcp__bus__land`).** `mcp__bus__land` with agent `bus-repair-work-start-name` and effort `maintenance:bus-repair`.
3. **Restart the web server (Maintainer, needs a shell in the main checkout).** `mise -C $MAIN run coord -- web restart`. The MCP server runs `actions.run` in its own process, so the `name` fix and new descriptions reach every Session only after this; tools come by `notifications/tools/list_changed`, no agent is restarted.
4. **Check `name` works (Maintainer, needs `mcp__bus__work_start`).** When k47 (or the next item) is due, `mcp__bus__work_start` with its id and a `name` of 32 characters or fewer starts the worker under that name (no "multiple values for argument 'name'").
5. **Check the too-long refusal (Maintainer, needs `mcp__bus__spawn`).** `mcp__bus__spawn` with effort `bus-repair`, role `maintenance`, repo `$MAIN`, a task, and name `bus-repair-restart-waits-for-land` (33) is refused naming `1 to 32 characters (33 given)`; then `mcp__bus__agents_check` shows no agent of that name (nothing was set up).

## How it was tested without live state

- `mise run test` on conftest's private bus: all pass.
- tests/test_core.py: `fitted_name` keeps short names, fits long ones to 32 deterministically and keeps two long ones apart; `check_name` refuses empty, 33 characters, digit first, uppercase, a space, and `-` first.
- tests/test_lifecycle.py: `setup.space` with a 33-character name and `setup.tab` with an uppercase one are refused, and the bus has no record of either.
- tests/test_workqueue.py: `work.add` of `restart-waits-for-land` warns naming 33 characters, a short piece does not; `work start` spawns the fitted name; `work start --name br-queue` spawns `br-queue`.
- tests/test_actions.py: the `work_start` MCP tool function runs with a `name` argument and passes `--name`.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN log --oneline` to find this piece's commits by subject (`agent names are checked against Herdr's rule`, and the docs commit), `git -C $MAIN revert --no-edit <them, newest first>`, ask the Overwatcher to land the revert, then `mise -C $MAIN run coord -- web restart`.
3. **State:** none to put back; a `warning` on a work item reply is not stored.
