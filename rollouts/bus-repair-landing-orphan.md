# Rollout Plan: bus-repair, piece landing-orphan

A Landing opened by a land CLI that died before the committer's call (no pid, no phase) no longer blocks its worker until a web server restart: the worker's next `landing.open` settles it once it is older than `landings.ORPHAN_SECONDS` (60) and opens a new one (review of landing-record, k45, 2026-11-01 13:09).

## What it does to the live system

- **[landings.py](../src/coordinator/landings.py):** `landing.open`, finding an unfinished Landing for the same worker, first asks `_orphaned`: no pid, no phase, and opened over `ORPHAN_SECONDS` ago. Such a record is ended in the same op as refused `[system]` ("no process took it within 60 seconds ... main is untouched"), which keeps the worker's ready mark and approval, and the new Landing opens. A younger one, or one any process took, is still refused as before.
- **A late committer:** `landing.start` already refuses an ended Landing, so a committer that finally starts on a settled record runs nothing.
- **Diagram Debt:** landings.py registers bus ops, so this land records a debt.
- **Docs:** CLAUDE.md (Landing bullet), FAILURES.md.

## Guards kept

Not a moved job. `landing.open` still refuses a second Landing while one is unfinished and taken or within its grace; `restarted` still settles every unfinished Landing at server start.

## Live state migration

None: no record changes shape. A live orphan, if one exists, is settled by its worker's next land.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Approve (Maintainer, needs `mcp__bus__ready_approve`).** `mcp__bus__ready_approve` with agent `bus-repair-landing-orphan` and `head` the head the ready-to-land names.
2. **Land (Overwatcher, needs `mcp__bus__land`).** `mcp__bus__land` with agent `bus-repair-landing-orphan` and effort `maintenance:bus-repair`.
3. **Restart the web server (Maintainer, needs a shell in the main checkout).** `mise -C $MAIN run coord -- web restart`. Bus ops run in the server, so `landing.open` changes only after this. No MCP tool changes.
4. **Check (Maintainer, needs a shell in the main checkout).** `mise -C $MAIN run test -q tests/test_land.py -k cli_died` passes (conftest's private bus; nothing live touched).

## How it was tested without live state

- `mise run test` on conftest's private bus: 939 pass.
- tests/test_land.py `test_a_landing_whose_cli_died_before_the_committer_took_it_never_blocks_the_next_land`: the land CLI dies right after `landing.open` (committer.change raises); a second land within the grace is refused; with the grace at 0 the worker lands at once, the orphan ends `[system]` naming main untouched, and a late `landing.start` on it is refused.

## Rollback

1. **Revert (Maintainer, through a fresh Maintenance Agent's worktree, landed by the Overwatcher).** The Maintenance Agent, on a branch from main, runs `git log --oneline --grep 'piece landing-orphan' main` to find this piece's two commits, `git revert --no-edit <them, newest first>`, and `mise run test`; the Maintainer approves it with `mcp__bus__ready_approve`, and the Overwatcher lands it with `mcp__bus__land`, effort `maintenance:bus-repair`.
2. **Restart (Maintainer, needs a shell in the main checkout).** `mise -C $MAIN run coord -- web restart`.
3. **State:** none to put back; a Landing this piece settled stays ended, which the old code reads the same way.
