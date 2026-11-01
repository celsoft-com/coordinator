# Rollout Plan: bus-repair, piece land-named

Land takes only the branch head the Maintainer approved; worker_diff answers with a summary by default and one file's diff on request; `web follow --seconds N` ends by itself; the Maintainer's brief forbids pattern kills and inline quoted text.

## What it does to the live system

- **Land needs the approved head.** [system.py](../src/coordinator/system.py) `land(worktree, since, head)`: under the main lock, before any rebase, `approved` resolves `head` in the worker's repo and refuses:
  - a head that is not a commit;
  - a branch whose head is past it, naming each extra commit (`git log --oneline head..HEAD`);
  - a branch whose head is elsewhere (rebased or reset since).
  - After the tests it fast-forwards main to the commit the tests ran on (`tested`), never the branch name, and refuses a branch that moved while they ran.
- **The head is required.** [cli.py](../src/coordinator/cli.py) `cmd_land` refuses without `--head` unless `--since` is given (finishing a landing that crashed after its fast-forward, where the branch was already rebased). The MCP `land` tool gets a `head` parameter ([actions.py](../src/coordinator/actions.py)); a land with no head is refused through the usual run message (`land-refused`).
- **worker_diff summary.** [repair.py](../src/coordinator/repair.py): the default answer is `head`, `branch`, `base`, `commits`, `stat`, `files`, `uncommitted`, with no diff; `file` adds that one file's diff (capped at `DIFF_LIMIT` as before), and a file the branch does not change is refused naming the changed ones. `coord repair worker_diff <agent> --file PATH` is the same.
- **web follow --seconds.** [web.py](../src/coordinator/web.py) `follow(seconds=...)` returns once that many seconds have passed; with no `--seconds` it runs as before.
- **Briefs and docs.** roles/maintainer.md rules 14 (ready-to-land names `head`), 30 (no pattern kills), 31 (long text never inline); roles/maintenance.md and roles/harness.md rule on reports (name the head; no commit after ready without a new report); `harness.kickoff` asks for the head; the overwatch skill's Review and Land steps; CLAUDE.md (Maintainer, Landing, Repair tools, Web Page); FAILURES.md (four entries).
- **Behavior change for the Overwatcher.** Every land after this one must pass `head`. A Harness Agent's ready-to-land names it too.
- **Not changed (reported to the Maintainer).** `work start` passes only an item's text as the Task, never its notes ([cli.py](../src/coordinator/cli.py) `cmd_work_start`, `task=item["text"]`).

## Live state migration

None. No state shape changes: `head` is an argument, worker_diff's answer is read only by its caller, and the run records are unchanged. Nothing was run against the live `tmp/` or a copy, since nothing reads or writes state differently.

## Bring-up after Landing

Each step names the one agent that runs it. `MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mcp__bus__land` with `effort maintenance:bus-repair`, `agent bus-repair-land-named`, and **no** `head`: the land runs the CLI landed on main now, which has no `--head`, and the running server's tool schema has no `head` parameter, so passing one would be refused. This is the last land without one.
2. **Restart the web server on the landed code (Maintainer).** `mise -C $MAIN run coord -- web restart`. This brings the new `land` schema (`head`) and `worker_diff` schema (`file`) to every open Session by `notifications/tools/list_changed`; no agent is restarted.
3. **Check the tools reached an open Session (Maintainer).** In its own Session, the `mcp__bus__worker_diff` schema lists `file`, and `mcp__bus__land`'s lists `head` (ToolSearch `select:mcp__bus__worker_diff,mcp__bus__land`). A Session whose stream gave up gets them at its next start; note it, do not restart it.
4. **Check worker_diff (Maintainer).** `mcp__bus__worker_diff` on any running worker answers in one short result with `head` and `files` and no `diff`; with `file` set to one of its `files`, it answers with that file's diff.
5. **Check the head check (Maintainer, at the next land).** Its ready-to-land names `head`; the Overwatcher's land passes it and lands. If the worker added a commit since, the run message is `refused` naming the extra commit; review it and send a new ready-to-land.
6. **Check follow --seconds (Maintainer).** `mise -C $MAIN run coord -- web follow --seconds 5` exits by itself within about 6 seconds, and the Overwatcher's own `web follow` Monitor is still running (its Heartbeat in the health box stays fresh). Unchecked from a Herdr pane; checked by test only.
7. **Re-read (every running agent named by Landing's `files` message).** Landing tells the Maintainer, the Overwatcher, and Harness Agents which briefs and skills changed (roles/maintainer.md, roles/maintenance.md, roles/harness.md, the overwatch skill, CLAUDE.md). No Watcher restart is needed: no Watcher's code changed except `web follow`'s new option, which is off unless asked for.
8. **Tell the Overwatcher (Maintainer).** Through the bus: every land from now on passes `head` from the ready-to-land; worker_diff gives the summary, and `file` one file's diff.

## How it was tested without live state

- `mise run test`: 739 passed, on a private bus; no test reaches the live server's port or the live `tmp/` (conftest).
- **tests/test_land.py**, with a real main checkout, origin, and worktree in the test's temp dir and faked mise and Herdr:
  - `test_land_takes_only_the_approved_head_and_names_commits_added_after_it`: a commit after the approved head is refused naming it; a head not on the branch and a head that is no commit are refused; no test run, main unmoved; landing the new head lands it.
  - `test_land_needs_a_head_unless_it_finishes_a_crashed_landing`: `cmd_land` with neither is refused.
  - `test_land_refuses_a_branch_that_moves_while_its_tests_run`: a commit made during the test run is refused; main unmoved.
  - Every existing land test now passes the head (or `--since`).
- **tests/test_repair.py**: worker_diff's summary has the head and files and no diff; `file` gives one file's diff; an unchanged file is refused; `coord repair worker_diff --file` parses and answers the same.
- **tests/test_web.py** `test_web_follow_with_seconds_stops_by_itself`: on a fake clock, follow returns after 5 seconds.

## Rollback

1. **Code and docs (Maintainer, through a worker's revert branch the Overwatcher lands).** `git -C $MAIN log --format=%H --grep 'Plan bus-repair, piece land-named' main` names this piece's commits on main, newest first (`b2d99df`, `85f6e35`, and the docs commit before any rebase at Landing); `git revert --no-edit` each in that order on the revert branch, then `mise run test`. That revert's own land runs this piece's code, so the Overwatcher passes `head`.
2. **Server (Maintainer).** `mise -C $MAIN run coord -- web restart`, which takes back the old tool schemas by notice.
3. **State (nobody).** Nothing to undo.
