# Rollout Plan: bus-repair, piece landing-record

DESIGN.md gap 16, step 3: one Landing record. Each land is one record on the bus (`landings`, `l<N>`), run phase by phase by the committer's own process, holding main only from `checked` through `pushed`, and finished by the next web server when its process dies past its fast-forward. `--since` is gone.

## What it does to the live system

- **New module [landings.py](../src/coordinator/landings.py), new bus state `landings` and `landing_ids`, new ops** `landing.open`, `landing.start`, `landing.phase`, `landing.tell`, `landing.end`, `landing.get`, `landing.list`, `landing.unfinished` (the system or the Overwatcher only). `landing.open` refuses a second Landing of a worker while one is unfinished; `landing.phase` refuses a phase out of order or after the Landing ended, so a process that lost its Landing stops before it acts.
- **The committer runs every phase** ([committer.py](../src/coordinator/committer.py)): `perform` for `land` calls `landings.run(id, root, hold)`, which takes main's lock (still only in committer.py) for `checked` through `pushed` and then runs `told` and `retired` in the same process. `told` is one bus op (`landing.tell`): the files change (never routed to the worker, which retires next; `publish` takes `skip`), `work.landed`, each Plan piece logged on its Maintenance Effort with any Hold cleared, and the `landed` Journal entry, so it is all or nothing and never sent twice. `retired` runs `cli.retire` and skips a worker already retired.
- **`checked` owns main clean inside the hold:** DESIGN.md edits no Architect owns are set aside with `architect.set_aside` and logged `design-set-aside` on the Architect page; edits an Architect owns are refused `[system]`. `committer._run_change`'s set-aside before the lock is gone.
- **Server start** ([busserver.py](../src/coordinator/busserver.py)): after `runs.restarted`, `landings.restarted` settles every unfinished Landing in a thread: its process alive, it waits for it; past `fast-forwarded` (or `tested` with main already holding the tested head), `committer.finish(id)` runs the rest in a new committer process under the stop gate; before that, `landing.end` refuses it `[system]` with main untouched, keeping the ready mark and approval.
- **`cmd_land`** keeps only the approval checks and calls `landings.land`, which opens the record and calls `main.change` with `{"landing": id}`; on a lost reply (`bus.Unanswered`) it waits on the record, so the run's result is the Landing's. The `[unknown]` kind is no longer produced by a land (still in `system.KINDS`).
- **Refusal kinds:** `landing.end` with kind `worker` lifts the ready mark and its approval in the same op (was in `cmd_land`); `busy`, `system` keep them.
- **Run steps** ([runs.py](../src/coordinator/runs.py)): `runs.step`, `runs.env`, `last_step`, `COORD_RUN_STEPS`, and the `tmp/runs/*.jsonl` step files are gone; a run's step comes from `runs.DOING`, and a land's is its Landing's phase (`landings.doing`, e.g. `l3 tested, next fast-forwarded (since ...)`), in still-running messages, the overdue Failure, `run_list`, and the stop gate's refusal.
- **Removed:** `system.land`, `system.landing`, the `land` tool's `since` parameter, and `coord land --since`.
- **Bus files:** `landings` joins `routing.BUS_FILES`, so this landing records Diagram Debt for the Architect.
- **Docs:** CLAUDE.md (Landing, One committer, Long tool calls) and GLOSSARY.md (Landing).

## Guards kept

Every check the old `system.landing` and `cmd_land` made, and where it now is:

- Fit to land (`candidate.fit`): `checked`.
- Live checkout clean, DESIGN-only dirt named as the Architect's: `checked` (now after setting aside unowned edits inside the hold).
- Head equals the approval (`system.approved`), extra commits named: `checked`.
- No approval, a given head not the approved one: `cmd_land`, before any record.
- Rebase conflicts aborted and named, leftovers cleared: `rebased`.
- Tests pass, branch not moved while they ran, PYTHONPATH and VIRTUAL_ENV stripped: `tested`.
- Fast-forward only to the tested commit: `fast-forwarded` (skipped when main already holds it, so it is idempotent).
- Install in a fresh process from main, push: `installed`, `pushed`.
- Only a `worker` refusal lifts the ready mark: `landing.end`.
- Stop gate holds a restart off a running Landing: unchanged (`main.change` and the land run both enter it; `committer.finish` too).

Dropped: `--since` (replaced by resume, as the design says). Nothing else.

## Live state migration

None: `landings` is new state, created by the first `landing.open`. Old run step files, if any are left in `$MAIN/tmp/runs/*.jsonl`, are never read again and may be deleted (Bring-up step 5).

## A Landing in flight at the switch

- This branch lands under the old code, whose land has no record; the stop gate refuses the web restart (step 3) while that or any other land runs, so no old-style Landing is cut by the restart, and the new server finds no `landings` and settles nothing.
- Between the fast-forward and the restart, a new land is refused cleanly before anything runs: the landed CLI calls `landing.open`, which the old server does not have (`the bus has no op landing.open`). So land nothing else until step 3.
- If the old server crashes mid-land before step 3 (not a planned restart), that land has no record and no `--since`; the Maintainer finishes it by hand (step 7).

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher, needs the land tool).** `mcp__bus__land` with agent `bus-repair-landing-record`, effort `maintenance:bus-repair`, after the Maintainer's `ready_approve`. It runs under the old code end to end.
2. **Hold further lands (Overwatcher).** Land nothing else until step 3 is done.
3. **Restart the web server, registering the Landing ops and resume (Maintainer, needs Bash in the main checkout).** `mise -C $MAIN run coord -- web restart`. It is refused naming the run while a Landing is under way; add `--wait 600` to wait for it instead. Every open Session gets `notifications/tools/list_changed` (the `land` tool loses `since`); no agent is started, restarted, or resumed.
4. **Check (Maintainer, Bash).** `git -C $MAIN log --oneline -3` shows the landed commits; `mcp__bus__run_list` with `live` true shows none; `tail -5 $MAIN/tmp/web/events.log` shows no traceback from the start.
5. **Clean old step files (Maintainer, Bash).** `ls $MAIN/tmp/runs/` then `rm -f $MAIN/tmp/runs/*.jsonl` (only files the old code left behind; the new code writes `.out`, `.err`, `.code` there, which it removes itself).
6. **First land on the new code (Overwatcher, then Maintainer).** The next `mcp__bus__land` answers with its run; while it runs, `mcp__bus__run_list` shows its step as `l1 <phase>, next <phase> (since ...)`; its `done` result carries `"landing": "l1"` and the usual `rebase`, `told`, `work`, `retired`; the Maintenance Effort's Journal has one `landed` entry for it.
7. **Only if the old server crashed mid-land before step 3 (Maintainer; unchecked).** Read what landed with `git -C $MAIN log --oneline <old main head>..main`; then, after step 3: `mcp__bus__retire` with the worker and why `landed before the Landing record switch`; `mcp__bus__work_close` on its item with the landed commits; `mcp__bus__journal` on the Maintenance Effort logging `landed` with the piece and commit; and ask the Overwatcher to `mcp__bus__broadcast` the changed files to re-read.

## How it was tested without live state

`mise run test` on conftest's private bus and temp git repos (the `live` fixture: a main checkout with an origin and a worker worktree), all passing. New in tests/test_land.py:

- A Landing whose process dies in each of `installed`, `pushed`, `told`, `retired` (the phase replaced by one that raises), with the reply lost and a new server's `landings.restarted`: finished from its phase; exactly one files message, one Plan piece entry, one `landed` entry, one retire; the record ends `retired` with the result the CLI printed.
- Dies in `checked`, `rebased`, `tested`: refused `[system]` with main at `base`, ready mark and approval kept, and the retry lands.
- Fast-forwarded but died before recording it: finished, not refused.
- A Landing whose process still runs at server start is left alone, then refused once its process is gone.
- `landing.open` refuses a second Landing of a worker; `landing.phase` refuses out of order and after the end.

Changed: every land test goes through `cmd_land` or `landings.land` (no `system.land`); stubbed land tests use conftest `landed_as`, which stands in for `checked` through `pushed` (main's lock in a temp dir) so `told` and `retired` run for real; tests/test_readiness.py's lost reply is now settled by a restarted server as `[system]`; tests/test_runs.py and tests/test_stopgate.py read a land's step through `runs.DOING`; tests/test_committer.py and the committer-child test in tests/test_readiness.py run the real child, which records its refusal on the Landing.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN revert --no-edit <landed commits, newest first>`, approve the revert's worker with `mcp__bus__ready_approve` and ask the Overwatcher to land it (it lands under this code, as a Landing record), then `mise -C $MAIN run coord -- web restart`.
3. **State:** none to put back; `landings` and `landing_ids` are ignored by the old code. To drop them: with the web server up, nothing (they are harmless); never edit `state.json` by hand.
