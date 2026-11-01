# Rollout Plan: web-page, piece chip-herdr

Rebuilds the unlanded commit `806edad` ("fix: the chip's Herdr half comes only from Herdr, one read per render", kept on branch `backup/web-page-chip-herdr-806edad`) on today's main, keeping only what main does not already do.

## What it does to the live system

- **A focused link no longer freezes a block.** The page's poll (`web.UPDATE`, `busy`) held any block containing the focused element; a tapped sidebar link keeps focus, so the `nav` block, and with it every sidebar chip, stopped updating until Sean tapped elsewhere. Now only a focused `textarea`, `input`, or `select`, or a field holding typed text, holds a block.
- **Every time on the page is Sean's local time in one format.** The Status Report's `updated ... UTC`, the Architect review time, Follow-Up dates, and Quality Review dates now go through `activity.stamp` like every other time: `HH:MM` today, `Day HH:MM` within the week, `Mon D HH:MM` older (new).
- **Docs.** CLAUDE.md (Web Page) states both.
- **Dropped from 806edad, since main supersedes it:** reading Herdr per render with no cache (main reads it once per render from the bus's mirror, `mirror.view`, which the brief names as the design); finding panes by Herdr agent name and the Maintainer's work by its Herdr tab label (main takes panes from the bus's agent records and Effort settings); the "hard control" CLAUDE.md paragraph and `tests/test_chip.py`, which tested that design. Every chip still renders through `web.herdr_state`; nothing in either half is computed, so "Never a fake status" holds.

## Live state migration

None: no state is read or written differently.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `web-page-chip-herdr` and effort `maintenance:web-page`.
2. **Restart the web server so it serves the new page (Maintainer).** `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`. No bus tool changed; no agent is started, restarted, or resumed.
3. **Check the page (Maintainer).** `mise -C $MAIN run coord -- jobs` shows every job running. Open the Web Page in a desktop browser, click a sidebar link, and watch a sidebar chip change on the next poll (unchecked from a worker: needs Sean's paired cookie). An Effort's Status Report reads `updated HH:MM` with no `UTC`.

## How it was tested without live state

- `mise run test`: 757 passed, including `tests/test_phone_width.py` and `tests/poll_dom.js` (through `tests/test_web.py`). Nothing ran against `$MAIN/tmp` or the live bus; tests use the private bus from `tests/conftest.py`.
- `tests/poll_dom.js` takes a `focused` element; `test_a_closed_decision_leaves_the_live_page_without_a_reload` shows a focused textarea holds its block and a focused link does not.
- `tests/test_page.py`: the three `stamp` formats, built from naive local times so the test holds on a DST change day (it failed on 2026-11-01 when built from a fixed offset), and the report card's local time.

## Rollback

1. **Revert (Maintainer).** In a new worktree off main: `git revert --no-edit` each commit of this piece, newest first, then `mise run test`, and ask the Overwatcher to land that branch.
2. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web stop` then `mise -C $MAIN run coord -- web start`.
3. **State.** Nothing to undo.
