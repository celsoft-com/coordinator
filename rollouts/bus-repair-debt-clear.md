# Rollout Plan: bus-repair, piece debt-clear

An `architect_save` clears only the Diagram Debt its run covered, so debt landed mid-run stays open for a run of its own (FAILURES.md, 2026-11-01, d44 and 040c901).

## What it does to the live system

- **[diagram.py](../src/coordinator/diagram.py):** `run_began(state)` is when the Architect whose edits a save commits began: its running Architect Queue item's `started`, else (a meeting) its latest `setting-up` or `starting` in its Lifecycle history, else None. `covered(state)` is the open debt a save covers: a running debt item's own `debts`, else open debt whose `at` is at or before `run_began`. `diagram.clear` with no `id` now clears `covered` (before: every open debt); with an `id` it is unchanged.
- **[architect.py](../src/coordinator/architect.py):** `save` still calls `diagram.clear` with no id, so it clears only `covered`; its result's `debt_cleared` names what it cleared.
- **[busserver.py](../src/coordinator/busserver.py):** the `diagram_clear` tool description says no id clears the debt your run covered.
- **Callers that change:** a save, or `diagram_clear` with no id, leaves debt recorded after the run began open; the Architect Queue runs it as its own debt item. A debt run's save no longer leaves its run-time debt behind, so no `debt-open` Failure for it. A save with no Architect ever started (no history) clears nothing; the Overwatcher clears such debt by id with `diagram_clear`.
- **Diagram Debt:** diagram.py and busserver.py are bus files (`routing.BUS_FILES`), so this land records a debt.
- **Docs:** roles/architect.md rule 8, CLAUDE.md (Architect bullet), FAILURES.md.

## Guards kept

Not a moved job; `diagram.clear` still refuses any caller but the Architect, the Overwatcher, or the system, and an unknown or cleared id.

## Live state migration

None: no bus state changes shape; open debt stays as it is.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Approve (Maintainer, needs `mcp__bus__ready_approve`).** `mcp__bus__ready_approve` with agent `bus-repair-debt-clear` and `head` the head the ready-to-land names.
2. **Land (Overwatcher, needs `mcp__bus__land`).** `mcp__bus__land` with agent `bus-repair-debt-clear` and effort `maintenance:bus-repair`.
3. **Restart the web server (Maintainer, needs a shell in the main checkout).** `mise -C $MAIN run coord -- web restart`. The bus ops run in the server, so the new clear applies only after this; the changed tool description reaches every open Session by `notifications/tools/list_changed`, and no agent is restarted.
4. **Check (Maintainer, needs `mcp__bus__diagram_debt`).** `mcp__bus__diagram_debt` lists this landing's debt; the next Architect debt run's save names only its own debt in `debt_cleared` and leaves anything landed during it listed.

## How it was tested without live state

- `mise run test` on conftest's private bus: all pass.
- tests/test_diagram.py, with a clock moving a minute per stamp and a temp git repo as the committer's root:
  - a debt run for d1 and d2, with a bus file landed mid-run (d3): the save clears d1 and d2, d3 stays open, the run's end raises no `debt-open` Failure, and the next queue step runs d3 alone;
  - a meeting started after d1 with d2 landed during it: the save clears d1, d2 waits on the queue;
  - no Architect ever started: the save clears nothing.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN log --oneline` to find this piece's commits by subject (`architect save clears only the debt its run covered`, and the docs commit), `git -C $MAIN revert --no-edit <them, newest first>`, ask the Overwatcher to land the revert, then `mise -C $MAIN run coord -- web restart`.
3. **State:** none to put back.
