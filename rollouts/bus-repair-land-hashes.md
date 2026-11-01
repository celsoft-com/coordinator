# Rollout Plan: bus-repair, piece land-hashes

When land rebases a worker's branch, its result names the approved head, the rebased head, main's head it went onto, and each approved commit as old and new hash with its subject; when it did not rebase, it says so and why.

## What it does to the live system

- **Land's result gains `rebase`.** [system.py](../src/coordinator/system.py) `landing` records the branch head and its fork point from main before the rebase, and after it builds `rebase` with `system.rehashed`, which pairs each approved commit with its rebased one by `git patch-id --stable`, else by subject; a commit the rebase dropped as already on main has `new` none.
  - Rebased: `{"rebased": true, "approved", "from", "to", "onto", "commits": [{"old", "new", "subject"}]}`.
  - Not rebased: `{"rebased": false, "why": "<branch> was already on top of main", "head"}`, or `"<branch> was already on main"` for a land finishing one that crashed after its fast-forward.
- **Run message and Journal.** Both already carry the whole result (`runs._finish` sends it as JSON; `cmd_land` logs `landed` with every key), so `rebase` reaches them with no other change.
- **No check changes.** The approved-head check still runs before the rebase; nothing else in land moved.
- **Docs.** CLAUDE.md (Landing), the overwatch skill's Land step (match `rebase.commits`, not `commits`), FAILURES.md (one entry).

## Live state migration

None. `rebase` is a new key in a result and a new Journal field; nothing reads old entries for it. Nothing was run against the live `tmp/` or a copy.

## Bring-up after Landing

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mcp__bus__land` with `effort maintenance:bus-repair`, `agent bus-repair-land-hashes`, and `head` the head the ready-to-land names. This land runs the code on main now, so its own result has no `rebase` yet.
2. **No web restart (nobody).** The `land` tool runs the landed CLI from the main checkout in a fresh process each time, and no tool schema changed.
3. **Re-read (Overwatcher, Maintainer).** Landing's `files` message names CLAUDE.md and the overwatch skill; each re-reads them. No Watcher restart.
4. **Check (Maintainer, at the next land).** Its `run` message names `rebase`; when main had moved, `rebase.commits` lists each commit of the ready-to-land by its old hash beside the new one on main (`git -C $MAIN log --format='%H %s' -<n>` matches the `new` hashes).

## How it was tested without live state

- `mise run test`: 746 passed, 1 failed: `tests/test_launch.py::test_the_headers_helper_gives_a_session_its_token`, which fails only when the tests run under a `claude` process started over two minutes before the test (the helper's `EARLY` check reads the nearest `claude` ancestor); it does not touch land and fails the same without this change. Landing runs tests from the web server's process, not under a Claude Session.
- tests/test_land.py, with a real main, origin, and worktree in the test's temp dir and faked mise and Herdr:
  - `test_land_that_rebases_names_each_approved_commit_old_to_new_hash_in_its_result_and_journal`: three approved commits, main moved by two commits (one the same as the worker's third); `rebase` names approved, from, to, onto, and each old hash with its landed new hash, the third with `new` none; the `landed` Journal entry carries the same.
  - `test_land_that_needs_no_rebase_says_so`, `test_land_of_a_branch_already_on_main_says_it_needed_no_rebase`.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch the Overwatcher lands).** `git -C $MAIN log --format=%H --grep 'Plan bus-repair, piece land-hashes' main` names this piece's commits, newest first; `git revert --no-edit` each in that order on the revert branch, then `mise run test`.
2. **State (nobody).** Nothing to undo; Journal entries that carry `rebase` stay readable.
