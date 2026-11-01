# Rollout Plan: bus-repair, piece run-list-size

`run_list` answers a short summary a Session can read.

## What it does to the live system

- **`run.list` op** ([runs.py](../src/coordinator/runs.py)): by default answers the newest `runs.RECENT` (20) runs the caller may see, newest first, each only id, tool, key, to, state, step, and age, every string cut to `runs.SUMMARY_CHARS` (160). `live` keeps only running or overdue runs. New `id` argument: that one run's full record (result, pid, files, failure), refused naming the id when the caller may not see it or it is not kept. It is read-only; nothing it writes changes.
- **MCP tool `run_list`** ([busserver.py](../src/coordinator/busserver.py)): schema gains `id` (string); description says it is a summary.
- **`coord runs`** ([cli.py](../src/coordinator/cli.py)): gains `--id r<N>`.
- **Order changed:** the list is newest first (was oldest first). No code in the system reads `run.list` but `coord runs` and the tool itself (checked with `grep -rn 'run.list\|run_list' src`).
- runs.py is in `routing.BUS_FILES`, so Landing records Diagram Debt; the change is only the shape of a read, so the Architect may clear it with `diagram_clear`.
- **Docs:** CLAUDE.md (Long tool calls), FAILURES.md entry.

## Live state migration

None: the `runs` list on the bus keeps its shape; only the answer is cut.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-run-list-size`, effort `maintenance:bus-repair`, and the approved `head`.
2. **Restart the web server so it serves the new answer and schema (Maintainer).** `mise -C $MAIN run coord -- web restart`. No agent is started, restarted, or resumed.
3. **Check (Maintainer).** `mise -C $MAIN run coord -- runs | wc -c` is a few KB at most, newest run first; `mise -C $MAIN run coord -- runs --id <the first id it lists>` shows that run's `result`.
4. **Check an open Session (Overwatcher, asked by the Maintainer).** Call `mcp__bus__run_list` and confirm the answer is short, newest first, with no `result`: that is server-side, so every Session gets it at once. Note whether the tool's schema offers `id`, but its absence is not a failure: tools/list_changed did not refresh the schema of a tool a Session had already loaded (work queue item k55, from mcp-arg-types), so an open Session may not offer `id` until its next start; meanwhile `coord runs --id r<N>` reads a full record.
5. **Give open Sessions `id` (Overwatcher).** The Overwatcher schedules a Rotation of each Session that needs `id` at a quiet point (no land running, its Inbox read); a fresh Session loads the new schema. Nothing is started, restarted, or resumed just for this.

## How it was tested without live state

- `mise run test` on conftest's private bus and temp dirs.
- New test in tests/test_runs.py: 60 runs with 2,000-character keys and 1,500-character results; the default answer is 20 summaries, newest first, no result, under 8 KB; `live` is only running runs; `id` gives the full record; an unknown id is refused. The MCP test checks an agent may not read another's run by id and the Overwatcher reads its result. Existing tests read full records through `id`.

## Rollback

1. **Revert (Maintainer, in a fresh Maintenance Agent's worktree, landed by the Overwatcher).** `git revert <the piece's commits, newest first>` on a branch from main, `mise run test`, then `mcp__bus__land` as in step 1.
2. **Restart (Maintainer).** `mise -C $MAIN run coord -- web restart`. A Session that saw `id` in the schema gets a refusal naming the unknown argument if it passes it, until its next start.
3. **State:** none to undo.
