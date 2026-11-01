# Rollout Plan: web-page, piece done-label

Herdr's done (a turn ended) rendered as a capitalized `Done` on agent cards and chips, which Sean read as Complete while the Effort had open Decisions (the Architect's ruling, msg 587).

## What it does to the live system

- **One renderer.** `web.herdr_state(state)` returns Herdr's words exactly as reported and their colour class; every chip, sidebar row, and the health box's Overwatcher row use it. Done and idle share the neutral `s-idle` class.
- **Lowercase.** The chip's Herdr half is now Herdr's own lowercase word (`done: Complete`, `idle: Holding`, `working: Building p2`, `no agent: Waiting on Sean`); it was capitalized before. The reported half is unchanged.
- **Not relabelled.** `done` stays `done`; "turn ended" is Sean's open Decision on the Architect page and is not built here.
- **Untouched.** Receipts show no Herdr state; Status Report labels (`Done because:`, `Blocked on Sean`) are the lead's report, not Herdr's, and keep their words.
- **Files.** `src/coordinator/web.py`, tests, CLAUDE.md (Never a fake status). No bus op, MCP tool, or state changes, so no Diagram Debt from bus files.

## Live state migration

None: rendering only.

## How it was tested without live state

- `mise run test` in this worktree: 636 passed, including `tests/test_phone_width.py` (Chrome at 390px) and `tests/poll_dom.js`.
- New `test_herdr_done_renders_exactly_like_idle_everywhere` in [tests/test_page.py](../tests/test_page.py): an Effort view with a done agent card, the sidebar, and the health box each render byte-for-byte like idle apart from the word, with no capitalized `Done` or `Idle`.
- No code from this worktree ran against the main checkout's `tmp/` or the live bus.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `web-page-done-label` and effort `maintenance:web-page`.
2. **Restart the web server so it serves the new page code (Maintainer).** `mise -C $MAIN run coord -- web stop`, then, once `lsof -nP -iTCP:8787 -sTCP:LISTEN` prints nothing, `mise -C $MAIN run coord -- web start`. No tool changed; no agent is started, restarted, or resumed.
3. **Check (Maintainer).** `mise -C $MAIN run coord -- jobs` shows every job `running`, `ok: true`. On the Web Page, an agent whose pane Herdr shows done reads lowercase `done` in the same grey pill as an idle one (unchecked from a worker: needs Sean's cookie).
4. **Git check (Maintainer).** `git -C $MAIN log --oneline -3` shows this branch's commits at main's head.

## Rollback

1. **Revert (Maintainer).** `git -C $MAIN revert --no-edit <fix commit> <rollout commit>` on a branch from a Maintenance Agent, landed by the Overwatcher like any change.
2. **Restart the web server (Maintainer).** Same commands as bring-up step 2.

No state to restore.
