# Rollout Plan: bus-repair, piece quality-band (DESIGN.md gap 17, step 1)

The Work Queue gets a `quality` band above `bus`, and Sean's freeze on new features becomes bus state that `work_start` enforces.

## What it does to the live system

- **Bands** ([workqueue.py](../src/coordinator/workqueue.py)): `PRIORITIES` is now `quality`, `bus`, `web`, `other`. `work_add`, `work_move`, and `plan route --priority` accept `quality`; a quality item sorts above every bus item in its lead's queue.
- **Freeze:** new bus ops `work.freeze` (on with a required `why`, or `on: false` to lift; Sean with no identity or the Overwatcher only, refused for anyone else) and `work.frozen` (read). The freeze is one top-level key, `work_freeze` (`at`, `by`, `why`), absent when not frozen.
- **Enforcement:** while frozen, `work.startable` (what `work_start` asks before it spawns) and `work.running` refuse an `other` item, naming the freeze, who set it, and why. Quality, bus, and web items start as before.
- **New MCP tool `work_freeze`** (Overwatcher only; `why`, `lift`) and CLI `coord work freeze [why...] [--lift]`.
- **Web Page:** a Work Queue card shows `New features frozen since <time>: <why>` when it holds `other` items, and each queued `other` item reads `Frozen: waits for the freeze to lift`. Items already show their band (`quality priority`).
- **Docs:** CLAUDE.md's first priority paragraph is now "Quality first, then bus, then Web Page"; roles/maintainer.md rules 2, 3, and 4 and roles/overwatch.md's priority paragraph say the same; CLAUDE.md's Work Queue bullet and GLOSSARY.md's Work Queue entry name the band and the freeze. Landing routes the role-file changes to the Maintainer and the Overwatcher as re-read notices.
- workqueue.py is a bus file, so Landing records Diagram Debt for the Architect Queue.

## Live state migration

None in code. Existing items keep their priority (`bus`, `web`, `other` are all still valid), and no `work_freeze` key means not frozen, so nothing changes until step 4 below. Moving existing gap 17 items into the new band is a bus op per item (step 5), not a migration.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `bus-repair-quality-band`, effort `maintenance:bus-repair`, and the approved `head`.
2. **Restart the web server so it serves the new op and tool (Maintainer).** `mise -C $MAIN run coord -- web restart --wait 600`. Every open Session is sent `notifications/tools/list_changed`; no agent is started, restarted, or resumed.
3. **Check the tool reached an open Session (Overwatcher).** Its tool list now has `mcp__bus__work_freeze` (ToolSearch `select:mcp__bus__work_freeze` returns a schema). If its stream gave up during the restart it gets the tool at its next start; meanwhile step 4 can use `mise -C $MAIN run coord -- work freeze ...` from its pane, which the Guard allows the Overwatcher (unchecked from a worker).
4. **Freeze new features (Overwatcher, which alone besides Sean may).** `mcp__bus__work_freeze` with `why`: `Sean, 2026-11-01: new features are frozen until gap 17 steps 1 to 4 land (DESIGN.md, Quality and cost first)`. Check: `mcp__bus__work_list` for the Maintainer's queue (`lead maintainer`) and `work_start` on any queued `other` item is refused naming the freeze (or skip the start and trust the tests).
5. **Move existing quality items into the band (Maintainer for its own queue; the Overwatcher for any other lead's).** `mcp__bus__work_list`, then for each open item that is gap 17 work (the page truth check, the meter, the start-hook splitter, slim CLAUDE.md, workers on Sonnet, fewer Sessions per change, turns that do nothing, and any page bug Sean reported): `mcp__bus__work_move` with `id` and `priority: "quality"`. Each goes to the end of the quality band in the order moved, so move them in the order they should run, then fix order inside the band with `work_move` `to`. A lead may move only its own items (`work.move` refuses otherwise), so items in a Coordinator's queue are moved by the Overwatcher with the same call.
6. **Check (Maintainer).** `mcp__bus__work_list` shows the quality items first; the bus-repair Maintenance Effort's page Work Queue shows `quality priority` on them and, if it holds `other` items, the freeze line (the page needs Sean's cookie, so this look is unchecked from a worker); `mcp__bus__failures` shows nothing new.

## How it was tested without live state

- `mise run test`: 943 passed, on conftest's private bus and temp dirs; no code ran against the main checkout's `tmp/` or the live bus.
- New tests in [tests/test_workqueue.py](../tests/test_workqueue.py): the quality band sorts above bus on add and on a priority change; only Sean or the Overwatcher freezes, a freeze needs why, a frozen `other` item is refused by `work.startable` and `work.running` naming the freeze while a quality item starts, Sean lifts it and the item starts; the Maintenance page shows the freeze line and the Frozen state.
- The existing test that parses every MCP tool's command with the real CLI parser covers `work_freeze`.

## Rollback

1. **Lift the freeze (Overwatcher).** `mcp__bus__work_freeze` with `lift: true` (removes `work_freeze` from the bus).
2. **Move every quality item back (Maintainer for its own; the Overwatcher for others).** `mcp__bus__work_move` with `priority: "bus"` for each item `work_list` shows at `quality`. This must come before the revert lands: the old code has no `quality` band and would fail ranking such an item.
3. **Revert (Maintainer).** Start a Maintenance Agent with `work_start` on a rollback item whose text says to `git revert --no-edit <landed commits, newest first>` in its own worktree, never on live main; review it, `ready_approve`, and ask the Overwatcher to land it.
4. **Restart (Maintainer).** `mise -C $MAIN run coord -- web restart --wait 600`.
5. **State:** nothing else to undo.
