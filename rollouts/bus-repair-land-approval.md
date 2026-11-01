# Rollout Plan: bus-repair, piece land-approval

DESIGN.md gap 16, step 2: approval on the bus. The worker's lead approves it at the head the bus marks it ready at, and `land` takes the head and its commits from that approval, so no head is relayed in chat.

## What it does to the live system

- **New bus op `agent.approve`** ([readiness.py](../src/coordinator/readiness.py)): only the worker's lead (or the system, for Sean at a terminal) approves; refused unless the worker is marked ready at exactly that head. The approval (`head`, `commits` each `sha`, `subject`, `patch`, `by`, `at`) is kept inside the ready mark (`ready.approval` on the agent's bus record), so `agent.unready` (`ready_clear`, a land refused `[worker]`) and a new `agent.ready` (a new `ready_check`) clear it with the mark. The cleared message to the worker says "and its approval" when there was one.
- **New Repair Tool `ready_approve`** (MCP `mcp__bus__ready_approve`, `coord repair ready_approve <agent> <head>`; the name `approve` stays the Dialog action): resolves a full or short head in the worker's worktree, refuses anyone but the worker's lead (the Maintainer for a Maintenance Agent, the Overwatcher for a Harness Agent; never the worker, never the Overwatcher for a Maintenance Agent), records the commits past main (`system.commits_of`).
- **`land` reads the approval** (`cmd_land`): refused `[system]` with no approval, refused `[system]` when a given `head` (MCP `head`, `--head`, now optional) is neither the approved head nor a prefix of it of at least 7 characters; otherwise passes the approved head and commits to the committer. Neither refusal is the worker's, so its mark and approval stand. `--since` still exists (step 3 retires it) and needs an approval like any land.
- **The rebase map pairs the recorded commits** (`system.rehashed(olds, news)`): `rebase.commits[].old` are the approved commits as the approval recorded them. `system.land` without commits (only tests) falls back to the branch's own commits past where it left main.
- **Role files:** roles/maintainer.md (step 14: approve with `ready_approve`, then ask to land without a head), roles/overwatch.md (Harness: approve it yourself; Land: decides when and in what order, checks the live system, never relays a head; `[system]` includes no approval), roles/harness.md (step 11: run `ready_check` and paste its report, since an approval needs a ready mark), roles/maintenance.md (clearing the mark clears any approval). CLAUDE.md and GLOSSARY.md name the tool.

## Guards kept

Every land refusal from before still stands with the same text: the approved-head check (`system.approved`, now fed the approved head), extra commits named, a branch moving while its tests run, and the kinds. Dropped: none. The "pass --head" SystemExit is replaced by the `[system]` no-approval refusal.

## Live state migration

None: no state changes shape. Workers already marked ready have no approval, so their lands are refused `[system]` until their lead approves them (Bring-up step 5).

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. This branch lands under the old code, so its own land still relays a head.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-land-approval`, effort `maintenance:bus-repair`, and `head` the head the Maintainer's ready-to-land names (the old rule, for this one land).
2. **Hold further lands (Overwatcher).** Land nothing else until step 4 is done: the landed CLI now needs an approval, and `ready_approve` exists only once the server restarts.
3. **Check no run is live (Maintainer).** `mcp__bus__run_list` with `live` true shows none.
4. **Restart the web server, registering `agent.approve` and the `ready_approve` tool (Maintainer).** `mise -C $MAIN run coord -- web restart`. Every open Session gets `notifications/tools/list_changed`; no agent is started, restarted, or resumed.
5. **Switch workers already reported ready (Maintainer, then Overwatcher).** The Maintainer runs `mcp__bus__ready_approve` with `agent <worker>` and `head <head its reviewed ready-to-land named>` for each Maintenance Agent it has already reviewed and approved in chat, then asks the Overwatcher to land it with no head. The Overwatcher does the same with `mcp__bus__ready_approve` for any Harness Agent it has reviewed. A worker reported ready without a passing `ready_check` (no mark) is refused `not marked ready`; it runs `ready_check` first.
6. **Check (Maintainer).** `mcp__bus__ready_approve` is in its own tool list (the notice reached it); `git -C $MAIN log --oneline -3` shows the landed commits; the first land after step 5 answers `done` with `rebase.approved` equal to the approved head. A Session whose stream gave up gets the tool at its next start; until then `coord repair ready_approve <agent> <head>` from its Bash does the same as its caller (unchecked from a Herdr pane).

## How it was tested without live state

`mise run test` on conftest's private bus and temp git repos, all passing (873). New in tests/test_readiness.py: only the lead approves (the worker, the Overwatcher for a Maintenance Agent, and a Coordinator are refused), only at the ready head, a short head resolves, the commits are recorded; a new `ready_check` and `ready_clear` both clear the approval and the worker is told; the Overwatcher approves a Harness Agent and the Maintainer may not; `coord repair ready_approve` parses. tests/test_land.py: land is refused `[system]` with no approval and with a head that is not the approved one, keeping the approval, then lands with a short approved head; a branch moved past its approval is refused `[worker]` and the approval is gone; every other land test lands from an approval (conftest `approve`). Stubbed land tests use conftest `approved_as`.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN revert --no-edit <landed commits, newest first>`, ask the Overwatcher to land the revert (the reverted CLI takes `head` again; the revert itself lands under this code, so approve it first with `ready_approve`), then `mise -C $MAIN run coord -- web restart`.
3. **State:** none to put back; an `approval` left inside a ready mark is ignored by the old code and goes with the mark.
