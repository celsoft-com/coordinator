# Rollout Plan: bus-repair, piece pause-noop

## Effect on the live system

- The `pause` bus op now refuses a token that names no page (`no page '<token>' to pause: ...`) instead of reporting success, and writes into the page's stored settings even when its record has none.
- Reads (`held`, `paused`, `pause.show`) behave as before.
- No new or changed MCP tool, no state shape change.

## State migration

- None: the op only writes `settings.paused` on existing page records, the same key as before.

## Bring-up (after Landing)

1. Maintainer: `mcp__bus__run_list` with `live` true, and wait until it is empty, since a restart marks a running run lost.
2. Maintainer: ask the Overwatcher to run `coord web restart` from the main checkout, so the server loads the new `holds.py`.
3. Maintainer: `mcp__bus__pause_show` returns as before (checks the server answers with the new code).
4. Maintainer: on the Web Page, press Pause then Unpause on the Harness page and see `paused` then `resumed` in its Activity.

No agent needs a restart or re-read: no brief, skill, or CLAUDE.md rule changed beyond FAILURES.md.

## Testing without live state

- `mise run test` (802 passed) in this worktree on the conftest sandbox bus.
- New tests in `tests/test_holds.py` failed on the old code (8 failures) and pass on the new.

## Rollback

1. Maintainer: start a Maintenance Agent to `git revert --no-edit <hash>` of the landed commit titled "fix(bus): pause refuses a token that names no page and writes the page's stored settings" on a branch, and ask the Overwatcher to land it.
2. Then the bring-up steps 1 to 3 above.
3. State: nothing to roll back; a pause recorded by the new code is the same `settings.paused` the old code reads.
