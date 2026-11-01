# Rollout Plan: web-page, piece done-open

Closes DESIGN.md gap 11 (Status Reports and Decisions): no page (Effort, Maintenance Effort, Harness, Architect) may be done while a Decision on it is open. Sean: "I have a lot of items in the web page marked Complete but that still have questions open. That's a system design flaw that needs to be impossible."

## What it does to the live system

- **New bus ops, in [reports.py](../src/coordinator/reports.py)**, registered by `bus.py` and listed in `routing.BUS_FILES`, so this Landing records Diagram Debt for the Architect:
  - `report.add`: the one way a Status Report is recorded (`Effort.report`, so `report set`, `report_set`, and every other caller). Under the bus lock it refuses a `done` report while any Decision on the page is open, answered or not, naming each by id and question and how to settle it (resolve, or the Overwatcher's force-close). An `abandoned` report closes every open Decision in the same op: each moves to `resolved` with outcome `Closed by the abandoned report: <summary>`, a Journal entry `abandon-closed`, and the ids under `closed` on the report.
  - `decision.add`: the one way a Decision is posted (`Effort.add_pending`, so `decide`, the Decision Gate's escalations, a Coordinator's chat question, `harness check`, and `quality post`). It refuses a page whose latest report is `done` or `abandoned` until a `working` (or `blocked`) report reopens it. A Coordinator's AskUserQuestion on such a page is denied by the PreToolUse hook with that reason.
  - `report.final_open` (read only): every page whose latest report is done or abandoned while a Decision is open.
- **Stop hook.** The Maintainer is never told to report done over an open Decision: with every piece landed and a Decision open, it is told which Decisions to settle first. A Coordinator is no longer told to report done while an answered but unresolved Decision is open (the existing resolve demand covers it).
- **`effort_check`** (repair tool, MCP and `coord repair effort_check`) reports a page done or abandoned over an open Decision, with its fix.
- **New command and tool:** `coord report final-open`, MCP `report_final_open`, for the Overwatcher only.
- **Behavior agents will notice:** posting a Decision on a page whose last report is done (for example `maintenance:throttle`, `server-jobs`, `bus-diagram`, `direct-sean`, and the Architect page today) is refused until the lead records a working report. That is the rule, not a regression.
- **Docs.** CLAUDE.md (Ending Efforts), GLOSSARY.md (Status Report). DESIGN.md is the Architect's and is untouched; it clears the Diagram Debt.

## Live state migration

None: no state is rewritten. Pages already done or abandoned over an open Decision are found by the listing and settled by hand (bring-up step 4).

Dry run on copies, never the live bus:

- Copied `$MAIN/tmp/bus/state.json` (06:1x UTC) to `/private/tmp/claude-501/-Users-seanodell-Development-worktrees-maint-web-page-done-open-seanodell-coordinator/a8edff90-cf61-4c49-b41a-c917e0a53c09/scratchpad/bus-copy/`, with no `server.json`, so the code takes the copy's lock itself and never reaches the live server.
- Pointed the code at it with `COORD_BUS_DIR=<copy>` and dropped my own identity with `env -u COORD_AGENT_TOKEN -u COORD_AGENT_ID`, running this worktree's `mise run -q coord -- ...`.
- `report final-open` printed `[]`; `repair effort_check` on `maintenance:throttle`, `maintenance:server-jobs`, `maintenance:bus-diagram`, `maintenance:direct-sean`, `architect:`, `harness:`, `claude-attribution`, and `platform-conversion` found no such problem. The copy's sha1 was the same before and after (`6a7a32ff...`), so both are read only.
- Positive control: a second copy (`.../scratchpad/bus-plant/`) with Decision `q99` planted on the done `maintenance:throttle`. `report final-open`, run twice, printed the same row both times: `{"effort":"maintenance:throttle","state":"done","reported":"2026-10-31T17:42:48+00:00","open":[{"id":"q99","question":"planted control"}],"fix":"settle q99 with resolve or force-close, or record a working report if work goes on"}`; `effort_check` named it too.
- So today's live bus holds no page done or abandoned over an open Decision. The likely source of what Sean saw is the path this piece closes: a Decision posted after a done report, then answered, shows the chip `Complete` while it stays unresolved.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `web-page-done-open` and effort `maintenance:web-page`. It runs the tests, fast-forwards main, installs, pushes, and publishes the landed files.
2. **Restart the web server so it serves the new ops and tool (Maintainer).** The server holds the bus and imported the old code: `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`. The restart sends every open Session `notifications/tools/list_changed`, so the Overwatcher gets `report_final_open` without a restart. No agent is started, restarted, or resumed.
3. **Check the server and the tool (Maintainer).** `mise -C $MAIN run coord -- jobs` shows every job `running`, `ok: true`; `mise -C $MAIN run coord -- report final-open` prints a JSON list (expected `[]`). Ask the Overwatcher to call `mcp__bus__report_final_open` and confirm it answers; if its Session shows no such tool, its stream gave up before this and it gets the tool at its next start (unchecked from a worker Session, which cannot see another Session's tool list).
4. **Settle any pages found (Overwatcher).** For each row of `report_final_open`: resolve each Decision with Sean's answer when he gave one, else `mcp__bus__force_close` with a reason, or tell the page's lead to record a working report when work goes on.
5. **Check the rule live (Maintainer).** `mise -C $MAIN run coord -- --maintenance web-page decide --about "done-open check" --context "rollout check, to be resolved at once"` while `maintenance:web-page` reports working posts `q<N>`; then `mise -C $MAIN run coord -- --maintenance web-page report set --state done --summary "check"` must be refused naming `q<N>`; then `mise -C $MAIN run coord -- --maintenance web-page resolve q<N> --answer "rollout check"` and confirm `report show` still has the earlier working report.

## How it was tested without live state

- `mise run test`: 625 passed. New tests in `tests/test_reporting.py` cover: done refused on every kind of page (Effort, Maintenance Effort, Harness, Architect) while a Decision is open, answered or not, naming it; abandoned closing every Decision with its reason in `resolved`, the Journal, and the report; a Decision refused on a done or abandoned page until a working report; a chat question on a done page denied with why; the Maintainer's Stop hook naming the open Decision instead of demanding done; a Coordinator not told to report done over an answered unresolved Decision; `effort_check` finding an old case; `report.final_open` and `coord report final-open` listing only done or abandoned pages with open Decisions.
- Tests run on the private bus `tests/conftest.py` gives them; the dry runs above ran only on copies.

## Rollback

1. **Revert (Maintainer).** In a new worktree off main: `git revert --no-edit <the two commits of this piece>` (newest first), then `mise run test`, and ask the Overwatcher to land that branch.
2. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web stop` then `mise -C $MAIN run coord -- web start`, so the old ops are served again and `report_final_open` drops from every open Session's tool list.
3. **State.** Nothing to undo: the only state this piece writes is through its ops, in the same shape as before (reports, pending, resolved, Journal). Decisions an abandoned report closed stay closed in `resolved` with their outcome; reopen one only by posting it again with `decide`.
