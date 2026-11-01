# Rollout Plan: bus-repair, piece unknown-effort

An Effort token naming no page is refused, never made; a new repair tool removes a page made by mistake.

## What it does to the live system

- **New [pages.py](../src/coordinator/pages.py)**, the one rule for Effort tokens: `find` (moved from `holds.page`, unchanged), `require` (refuse a token naming no existing page, listing the real ones; the Overwatcher's page, `harness:`, and `architect:` always pass), read-only op `page.known`, and op `page.remove`. It is added to `routing.BUS_FILES`, so Landing records Diagram Debt for the Architect.
- **`Effort.maintenance(slug)` only finds now**, refusing an unknown slug with that message; **`Effort.open_maintenance(slug)`** makes one and is called only by `plan route --to maintainer`. `Effort.current` refuses unknown Effort and Maintenance Effort tokens through the same message.
- **Every Effort-scoped bus MCP tool** (`decide`, `report_set`, `hold`, and the rest in `actions.ACTIONS`) is refused in `actions.check`, before anything runs, when its token names no page.
- **`work.add`** refuses an Effort token naming no page.
- **`coord land`** logs a landed `Plan <slug>, piece <id>` only into a Maintenance Effort that exists (was: any Plan slug, making the page).
- **New repair tool `page_remove`** (`mcp__bus__page_remove`, `coord repair page_remove <effort> <why>`): removes an Effort or Maintenance Effort page; refused for a permanent page, an unknown token, or while it has a Roster, an open Decision, an agent in its Lifecycle, or an open Work Queue item; the Overwatcher, Sean, or the Maintainer (Maintenance Efforts only). Its bus state is written to `tmp/bus/removed/<efforts|maintenance>/<slug>-<stamp>/state.json` and its folder moved to `files/` beside it; the Overwatcher's Journal logs `page-removed`.
- **Docs:** CLAUDE.md (Repair tools), GLOSSARY.md (Repair Tool), FAILURES.md entry.

## Guards kept

`holds`'s `pause` op still refuses an unknown page with its own message, reading `pages.find`. `Effort.create` still refuses an existing slug; `open_maintenance` keeps the old slug check (lowercase letters, digits, dashes).

## Live state migration

None for the code: no state shape changes. The one state change is removing the stray page, step 4 below.

Dry run, on a copy outside the main checkout: copied `$MAIN/tmp/bus/state.json` to `<scratchpad>/copy/bus/` and `$MAIN/tmp/maintenance/no-such-effort-check` to `<scratchpad>/copy/maintenance/` (no `server.json`, so the copy's bus ran in-process under its own lock), then ran from this worktree with `COORD_BUS_DIR=<scratchpad>/copy/bus` and `effort.MAINTENANCE`, `effort.OVERWATCH` set to the copy's folders, `repair.run("page_remove", None, effort="maintenance:no-such-effort-check", why=...)`. First run: removed, state kept with `files/`, 14 Maintenance Efforts left. Second run: refused, `no Maintenance Effort 'maintenance:no-such-effort-check'`, nothing changed. The live page has no Roster, no open Decision (q1 was closed by its abandoned report), no agent naming it, and no Work Queue item, so step 4 passes.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-unknown-effort`, effort `maintenance:bus-repair`, and the approved `head`.
2. **Restart the web server so it serves the new ops and tool (Maintainer).** `mise -C $MAIN run coord -- web restart`. This sends every open Session `notifications/tools/list_changed`; no agent is started, restarted, or resumed.
3. **Check the tool reached an open Session and the refusal works (Maintainer).** In the Maintainer's own Session, `mcp__bus__page_remove` is listed; `mcp__bus__journal` with effort `no-such-other` is refused naming `no Maintenance Effort 'maintenance:no-such-other'`, and the sidebar shows no new page.
4. **Remove the stray page (Maintainer).** `mise -C $MAIN run coord -- repair page_remove maintenance:no-such-effort-check "made by mistake: decide named a slug that did not exist (FAILURES.md 2026-11-01)"` (run in the Maintainer's pane, so its token makes it the caller; unchecked from a Session like that one, since a worker may not touch the live bus).
5. **Check (Maintainer).** `ls $MAIN/tmp/bus/removed/maintenance/` shows `no-such-effort-check-<stamp>/` with `state.json` and `files/`; `ls $MAIN/tmp/maintenance/` has no `no-such-effort-check`; `mcp__bus__journal` (Overwatcher's page, as the Overwatcher) or the Web Page's Overwatch Activity shows `page-removed`; the sidebar's Maintenance list no longer shows it.

## How it was tested without live state

- `mise run test` on conftest's private bus and temp dirs, all passing.
- New tests/test_pages.py: unknown Effort and Maintenance Effort tokens refused with the real ones listed and no page made; `actions.check` refuses `decide` with effort `no-such-effort-check` for the Maintainer; `work.add` refuses an unknown page; `page_remove` refused for a Coordinator, the Maintainer on an Effort, a permanent page, an unknown token, an open Decision, a Roster, and a running agent, then removes the page, keeps its state and folder, and logs `page-removed`; `coord repair page_remove` parses.
- Existing tests that made Maintenance Efforts by naming them now make them with `open_maintenance`, as `plan route` does.
- The dry run above on a copy of live state.

## Rollback

1. **Overwatcher:** none; the Maintainer reverts.
2. **Maintainer:** `git -C $MAIN revert --no-edit <landed commits, newest first>`, ask the Overwatcher to land the revert, then `mise -C $MAIN run coord -- web restart`.
3. **State:** the stray page needs no putting back. If a page removed with `page_remove` is ever wanted again, its whole bus state is in `tmp/bus/removed/<kind>/<slug>-<stamp>/state.json` and its folder in `files/` beside it; no tool puts it back yet, so the Maintainer raises that as a missing repair tool.
