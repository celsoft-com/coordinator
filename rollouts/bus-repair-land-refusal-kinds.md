# Rollout Plan: bus-repair, piece land-refusal-kinds

A land refusal carries its kind through every layer and only a worker refusal lifts the ready mark; the rebase result has one shape. Landing design review (tmp/maintenance/bus-repair/reviews/review-landing.md), findings 3 and 6.

## What it does to the live system

- **`system.LandError(why, kind)`**, kind one of `system.KINDS`: `worker` (not a linked worktree, unclean worktree, head not the approved one, rebase conflict or failure, tests failed, branch moved while they ran, a Harness Agent's stray paths), `busy` (main held by another change past the land's wait), `system` (live checkout dirty, unsaved DESIGN.md, `since` not on main, any git command failing, the committer's process crashing, the server down), `unknown` (`bus.Unanswered`: the reply was lost, the land may have run on; was uncaught).
- **The kind travels as text:** a refusal's text starts `[<kind>]`, so it crosses the committer's process (JSON), the `main.change` bus reply, the CLI's `error:` exit, and the run message unchanged; `LandError.of` reads it back (untagged text is `system`). `committer.perform` tags `mainlock.Busy` as `busy` for a land only; saves and set-asides keep their refusal text as before.
- **`cmd_land` clears the ready mark only for `worker`.** `busy`, `system`, and `unknown` keep the worker frozen for the retry. The Harness stray-path check moved inside the same `try`, as a `worker` LandError (was a bare SystemExit that cleared the mark itself).
- **`rebase` in the land result, run message, and `landed` Journal entry is always** `{rebased, why, approved, landed_head, onto, commits:[{old, new, subject}]}`, old equal to new when nothing moved (was three shapes: `{rebased, why}`, `{rebased, why, head}`, or `{rebased, approved, from, to, onto, commits}`). `from` and `to` are now `approved` and `landed_head`.
- **`ready_check`** refuses with the reason alone (`e.why`), no kind tag, as before.
- **Docs:** CLAUDE.md (Landing, Repair tools), roles/overwatch.md (Land step: the one shape and the four kinds), roles/maintainer.md and roles/maintenance.md (which refusals clear the mark).

## FAILURES.md entries it addresses

No new entry. It repairs:

- **2026-11-01: a worker changed its worktree after reporting ready**: the freeze now survives a transient refusal, so it is lifted only when the worker must change something.
- **2026-11-01: the Overwatcher could not see a land's result through MCP**: the refusal now names whose it is.
- **2026-11-01: a rebased land could not be matched to the approved commits by hash**: `rebase.commits` is there on every land, not only a rebased one.

## Guards kept

Every refusal the land made before it still makes, with the same text after the `[<kind>]` tag. A refusal of the worker's own branch still clears the mark and tells the worker in its Inbox.

## Live state migration

None: no bus state changes shape. Journal entries already written keep their old `rebase` shapes; only new ones use the one shape.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-land-refusal-kinds`, effort `maintenance:bus-repair`, and the approved `head`. The next land's CLI and committer processes start fresh from main, so they run the new code with no restart.
2. **Check no run is live (Maintainer).** `mcp__bus__run_list` with `live` true shows none.
3. **Restart the web server, so `ready_check` (run in the server) refuses without a kind tag (Maintainer).** `mise -C $MAIN run coord -- web restart`. No bus tool changes, so no Session needs new tools; no agent is started, restarted, or resumed.
4. **Check (Maintainer).** `git -C $MAIN log --oneline -3` shows the landed commits; the land's run message for step 1 has `rebase` with `approved`, `landed_head`, `onto`, and `commits`. The next refused land's run message starts `refused: error: [<kind>]`.

## How it was tested without live state

- `mise run test` on conftest's private bus and temp git repos, all passing.
- tests/test_readiness.py: `test_only_a_refusal_of_the_workers_own_branch_lifts_the_mark` holds `mainlock` (refused `[busy]`), dirties the live checkout (`[system]`), and loses the committer reply (`[unknown]`), and the ready mark and the worker's Inbox are untouched after all three; `test_a_refused_land_clears_the_mark_and_tells_the_worker_why` now asserts `[worker]`; `test_a_refused_land_keeps_its_kind_through_the_committers_process` runs the real committer child process and reads the kind back from the bus.Refused text.
- tests/test_land.py: the rebased, no-rebase, and already-on-main tests assert the one shape; the main-held test asserts `[busy]` and `kind == "busy"`.
- tests/test_harness.py: the stray-path refusal is `[worker]`.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN revert --no-edit <landed commits, newest first>`, ask the Overwatcher to land the revert, then `mise -C $MAIN run coord -- web restart`.
3. **State:** none to put back; Journal entries written meanwhile keep the one rebase shape, which nothing reads by key.
