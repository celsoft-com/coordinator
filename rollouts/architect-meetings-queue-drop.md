# Rollout Plan: architect-meetings, piece queue-drop

DESIGN.md gap 15, second piece (the Architect's ruling, after the first piece landed on its own): the Overwatcher may remove a waiting or filed item from the Architect Queue with `architect_queue_drop`, never a running one, logged in the Architect page's Journal.

## What it does to the live system

- **New bus op `architect.queue_drop`** ([architect_queue.py](../src/coordinator/architect_queue.py)), served as the bus MCP tool `architect_queue_drop` (`id`, `why`, both required). Overwatcher only (the system's own processes too, as every op allows); any other role is refused.
- **Refused:** a running, done, or rode item (naming its state), the virtual `debt` item (debt is cleared with `diagram_clear`), and an unknown id.
- **On a drop:** the item leaves `architect_queue.items`; every Architect Inbox message tied to it (`review` = id) is marked read with `dropped`, so no Architect ever reads or is woken for it; any open expected reply on those messages is closed (`dropped`), so the sender gets no overdue Failure; each sender that is an agent on the bus is told with a system message naming the item and why (skipped without failing when that agent is paused or stopped); the Architect page's Journal gets `queue-dropped` with id, item, why, by, and message count, shown in Activity as `<by> dropped <item> (<id>) from the Architect Queue: <why>`.
- **Docs:** CLAUDE.md (Architect Queue), GLOSSARY.md (Architect Queue code line), the overwatch skill and roles/overwatch.md name the tool. DESIGN.md is the Architect's and untouched; `architect_queue.py` and `busserver.py` are bus files, so this Landing records Diagram Debt, which marks gap 15's second piece built.

## Live state migration

None: no state is rewritten and no new state shape is read by old code (a dropped item is simply gone; `dropped` on a message and an expectation is extra data old code ignores).

Dry run on a copy: `$MAIN/tmp/bus/state.json` copied at 10:27 UTC (sha1 `7da688e5...`) to `/private/tmp/claude-501/-Users-seanodell-Development-worktrees-maint-architect-meetings-queue-drop-seanodell-coordinator/597c8e1c-c0b6-4a73-9204-2573dbee90ac/scratchpad/bus-copy/` (no `server.json`, so the script took the copy's lock itself), run twice from this worktree with `env -u COORD_AGENT_TOKEN -u COORD_AGENT_ID -u PYTHONPATH -u VIRTUAL_ENV COORD_BUS_DIR=<copy> uv run --quiet python -I <scratchpad>/scripts/dry.py`. The live queue had nothing waiting or filed, so the script files a plain system message, drops it, and tries the same drop again:

```
before: {"mode": "off", "waiting": [], "filed": []}
drop: {"dropped": "w28", "item": "Filed from system", "messages": 1, "told": []}
again: no Architect Queue item w28
after: {"waiting": [], "filed": []}
(second run: the same with w29)
```

The copy's Architect Journal then held two `queue-dropped` entries and both messages carried `dropped`. A second drop of the same id is refused, so the op is safe to repeat.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `architect-meetings-queue-drop`, effort `maintenance:architect-meetings`, and the head the Maintainer approved. It runs the tests, fast-forwards main, installs, pushes, and publishes the landed files (re-read notices for the overwatch skill, roles/overwatch.md, CLAUDE.md, GLOSSARY.md).
2. **Restart the web server so it serves the new op and tool (Maintainer).** First `mcp__bus__run_list` with `live` shows no run going (a restart marks one `lost`), then `mise -C $MAIN run coord -- web restart`. That sends every open Session `notifications/tools/list_changed`; no agent is started, restarted, or resumed.
3. **Check the tool reached the Overwatcher (Maintainer).** The Maintainer asks the Overwatcher by `mcp__bus__send` to confirm ToolSearch `select:mcp__bus__architect_queue_drop` loads in its Session. If it is missing, the notice did not reach it: log it, never restart for it.
4. **Check refusal live (Maintainer).** `mcp__bus__architect_queue_drop` with id `w0`, why `rollout check` from the Maintainer's own Session is refused `only the Overwatcher drops Architect Queue work`. That proves the op is served and guarded without touching the queue.
5. **First real drop (Overwatcher, only when one is needed).** No synthetic item is dropped to test it; the first real use shows `queue-dropped` in the Architect page's Activity.

## How it was tested without live state

- `mise run test`: 792 passed. In `tests/test_architect_queue.py`: the Overwatcher drops a waiting question and a filed receipt; the Maintainer is refused; nothing starts; the Architect's `inbox` returns nothing and it is not woken; the asker's `expect` is closed and the asker is told why; the Journal holds both `queue-dropped` entries and Activity renders the line; a running item, `debt`, and an unknown id are refused and the running item keeps running; the tool is in `busserver.TOOLS` with `id` and `why` required.
- Tests run on the private bus `tests/conftest.py` gives them; the dry run used only the copy above.

## Rollback

1. **Revert (Maintainer).** In a new worktree off main: `git revert --no-edit` each commit of this piece, newest first, then `mise run test`, and ask the Overwatcher to land that branch.
2. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web restart`, so the op is no longer served and `architect_queue_drop` leaves every open Session's tool list by notice.
3. **State.** Nothing to undo: dropped items stay gone, and their messages stay read with `dropped`, which old code ignores. A drop cannot be undone after rollback either; that is the tool's meaning.
