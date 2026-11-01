# Rollout Plan: bus-repair, piece mcp-arg-types

Every bus MCP tool call is checked against its declared schema before anything runs, and every free-text argument is one string, so a string is never spread one word per character again (FAILURES.md, 2026-11-01, k41).

## What it does to the live system

- **New module [toolargs.py](../src/coordinator/toolargs.py):** `toolargs.check(name, schema, arguments)` refuses a call whose arguments do not fit: an unknown argument, a missing required one, a wrong type (string, integer, number, boolean, array with its item type and size), or a value outside an enum, each named with the type it wants, all in one refusal. Nothing is coerced.
- **[busserver.py](../src/coordinator/busserver.py):** `call_tool` runs that check first, for every tool in `TOOLS` and `LOCAL`, before the role check, any run, or any bus op. A refusal is an `isError` result as before.
- **[actions.py](../src/coordinator/actions.py):** these arguments change from array to string in their schemas: `work_note` `text`, `work_close` `note`, `work_hold` `reason`, `label` `text`, `architect_save` `message`, `architect_start` `task`. An array is left only where each item is separate: `report_set` `link`, `fact`, `drop`; `decide` `choice`; `attach` `targets`; `keys` `keys`; `harness` `args` (now described as `[slug, task]` or `[agent]`); `failure.close` `ids`.
- **`work_note` `replaces`** (CLI `coord work note --replaces N`, op `work.note` `replaces`): corrects note N (1 first) instead of adding one, keeping the old text as `was` with `fixed` and `fixed_by`.
- **Callers that change:** a Session still holding the old schema and sending an array to one of the six now gets a refusal naming the argument and `a string`; once the restart's `tools/list_changed` reaches it, it sends a string.
- **routing.BUS_FILES** gains toolargs.py (part of the bus MCP server); busserver.py and workqueue.py are already bus files, so this land records Diagram Debt.
- **Docs:** CLAUDE.md (Agent identity and Work Queue bullets), FAILURES.md.

## Guards kept

Not a moved job; every check `call_tool`, `actions.check`, and `actions.argv` made still runs, after the new schema check.

## Live state migration

None: no bus state changes shape. The one note fixed (k41) is fixed through the new `replaces` in the bring-up.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Approve (Maintainer, needs `mcp__bus__ready_approve`).** `mcp__bus__ready_approve` with agent `bus-repair-mcp-arg-types` and `head` the head the ready-to-land names.
1. **Land (Overwatcher, needs `mcp__bus__land`).** `mcp__bus__land` with agent `bus-repair-mcp-arg-types` and effort `maintenance:bus-repair`; it takes the head from the approval.
2. **Restart the web server (Maintainer, needs a shell in the main checkout).** `mise -C $MAIN run coord -- web restart`. This brings the new schemas to every open Session by `notifications/tools/list_changed`; no agent is started, restarted, or resumed.
3. **Check an open Session got the new schemas (Maintainer, needs its own bus MCP tools).** After the restart, the Maintainer's own `mcp__bus__work_note` schema shows `text` as a string and a `replaces` integer (unchecked: depends on the Maintainer's Session holding the stream open across the restart; if not, it gets them at its next start, and the server refuses a wrong type meanwhile).
4. **Check the server refuses a wrong type (Maintainer, needs `mcp__bus__work_note`).** `mcp__bus__work_note` with id `k41` and text `["x"]` (an array) is refused with `text must be a string, not an array`, and k41 gains no note.
5. **Fix the k41 note (Maintainer, needs `mcp__bus__work_list` and `mcp__bus__work_note`).** `mcp__bus__work_list` with `all` true, find k41's garbled note and its number N (1 first, in order shown); then `mcp__bus__work_note` with id `k41`, text the note as it should read (its letters with the spreading spaces removed), and `replaces` N. The result shows the note fixed with the old text under `was`.

## How it was tested without live state

- `mise run test` on conftest's private bus: all pass.
- tests/test_toolargs.py: every tool in `busserver.TOOLS`, `repair.TOOLS`, `architect.TOOLS`, and `actions.ACTIONS` declares an array only at the fixed list above and only plain types; a real bus server on a private port refuses, for every argument of every tool, a value of the wrong type (a string where an array is declared included) naming the argument and the type it wants, with `runs.call`, `actions.check`, and every bus op replaced by a recorder that stays empty; unknown, missing, and wrong arguments are named together.
- tests/test_workqueue.py: a note corrected by its number keeps what it said; a number past the notes is refused.
- tests/test_actions.py: `architect_save` takes its message as one string.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN log --oneline` to find this piece's commits by subject (`MCP tool arguments are checked against their schema`, `work_note corrects a note by its number`, and the docs commit), `git -C $MAIN revert --no-edit <them, newest first>`, ask the Overwatcher to land the revert, then `mise -C $MAIN run coord -- web restart`.
3. **State:** none to put back; a corrected k41 note keeps its old text in `was`, which the old code ignores.
