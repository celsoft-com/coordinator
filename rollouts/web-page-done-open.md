# Rollout Plan: web-page, piece done-open

Closes DESIGN.md gap 11 (Status Reports and Decisions): no page (Effort, Maintenance Effort, Harness, Architect) may be done while a Decision on it is open, and a done page shows why it is done or what is still open. Sean: "I have a lot of items in the web page marked Complete but that still have questions open. That's a system design flaw that needs to be impossible." and "It doesn't seem like they're actually done, can't tell."

## What it does to the live system

- **New bus ops, in [reports.py](../src/coordinator/reports.py)**, registered by `bus.py` and listed in `routing.BUS_FILES`, so this Landing records Diagram Debt for the Architect:
  - `report.add`: the one way a Status Report is recorded (`Effort.report`, so `report set`, `report_set`, and every other caller). Under the bus lock it refuses a `done` report while any Decision on the page is open, answered or not, naming each by id and question and how to settle it (resolve, or the Overwatcher's force-close). An `abandoned` report closes every open Decision in the same op: each moves to `resolved` with outcome `Closed by the abandoned report: <summary>`, a Journal entry `abandon-closed`, and the ids under `closed` on the report.
  - `decision.add`: the one way a Decision is posted (`Effort.add_pending`, so `decide`, the Decision Gate's escalations, a Coordinator's chat question, `harness check`, and `quality post`). It refuses a page whose latest report is `done` or `abandoned` until a `working` (or `blocked`) report reopens it. A Coordinator's AskUserQuestion on such a page is denied by the PreToolUse hook with that reason.
- **`effort_check`** (repair tool, MCP and `coord repair effort_check`) reports a page done or abandoned over an open Decision, with its fix. There is no separate listing (the Architect's ruling).
- **Stop hook.** The Maintainer is never told to report done over an open Decision: with every piece landed and a Decision open, it is told which Decisions to settle first. A Coordinator is not told to report done while an answered but unresolved Decision is open (the existing resolve demand covers it).
- **Web Page.** Beside a done or abandoned state, the page head shows `Done because: <landed pieces>; results: <labels>` and, in the warning colour, `Still open: <open Decisions; Hold; open Failures; Plan pieces not landed; Plan still <status>>`; the sidebar adds `· N still open`. It comes from `reporting.standing`, from bus and Plan facts: landed pieces are the Journal's `landed` entries plus main's `Plan <slug>, piece <id>` commit lines (cached per main head, so the page runs `git rev-parse main` once per done Maintenance page per poll and `git log` only when main moves). The chip is unchanged. Covered by the 390px phone-width test.
- **Behavior agents will notice:** a Decision on a page whose last report is done (today `maintenance:throttle`, `server-jobs`, `bus-diagram`, `direct-sean`, and the Architect page) is refused until the lead records a working report. That is the rule, not a regression.
- **Docs.** CLAUDE.md (Ending Efforts), GLOSSARY.md (Status Report). DESIGN.md is the Architect's and is untouched; it clears the Diagram Debt.

## Live state migration

None: no state is rewritten. Wrong pages are corrected with existing tools (bring-up step 4).

## Trace: harness q2 and q3, claude-attribution q5

Copy of `$MAIN/tmp/bus/state.json` taken 06:08 UTC, sha1 `6a7a32ff...`, at `/private/tmp/claude-501/-Users-seanodell-Development-worktrees-maint-web-page-done-open-seanodell-coordinator/a8edff90-cf61-4c49-b41a-c917e0a53c09/scratchpad/bus-copy/`. The page was rendered from it with this branch's `web.overview()` and `web.render()` (Herdr view taken from the copy's own mirror), by `scripts/render.py` in that scratchpad.

- **Effort `harness`** (`efforts.harness`; not the Harness page, which is `harness` at the top level and has no reports or Decisions). Settings `stopped: null`, Coordinator pane `w2D:pN` with no agent, no bus record for `coord-harness`. Latest report `working` at 21:45:13, short `p7 Harness Agent`. q2 (p4 Direct Coordinator design) and q3 (how far to go blocking AI attribution) are open and unanswered: each thread's last entry is from the Coordinator, none from Sean, and neither is superseded (different `about`). Rendered chip, sidebar and head: `No agent: Waiting on Sean`. Both show under Waiting on you and in Your next step. Agent cards: `harness-coordinator` `No agent: p7 blockers fixed, ready`, `harness-coordinator-audit` `No agent`, `harness-attribution` **`Done`** (Herdr's done, a turn ended).
- **Effort `claude-attribution`**: settings `stopped: null`, `hold: null`, Coordinator pane `w2D:pM` with no agent. Latest report `blocked` at 19:59:38, short `Waiting on empty repos`. q5 (pushing the cleaned git history) is open with an empty thread, so unanswered. Rendered chip: `No agent: Waiting on Sean`; Status Report `Blocked on Sean`.
- **Neither page renders Complete anywhere** on this copy. The only `Complete` chips are `bus-diagram`, `direct-sean`, `server-jobs`, `throttle` (all `Complete`, no open Decisions), and the Architect page, `Working: Complete` (Herdr working, latest report done).
- **What can read as done without being done**, each now covered:
  - A Decision posted on a page after its done report, then answered: before this piece the chip read `Complete` with the Decision still open (the reported half only counts unanswered Decisions). `decision.add` now refuses it, and `effort_check` and the page's Still open line catch any left from before.
  - A done Maintenance Effort whose Plan is not done: `bus-diagram` reads `Complete` while Plan `bus-diagram` is still `executing`. The page now says `Still open: Plan bus-diagram is still executing`.
  - Herdr's `Done` on an agent card (`harness-attribution`) is Herdr's turn-ended state, exactly as Herdr reports it, by the chip rule; this piece leaves the chip alone and the Maintainer may raise it with the Architect.
- So the trace does not show what Sean saw as Complete-with-questions on these three: on this copy they read Waiting on Sean. If Sean's view differed, it predates 06:08, or it was the agent card's Herdr `Done`.

## Audit: every page and Plan showing done, against what landed and what is open

Run twice on a second copy of the bus (`.../scratchpad/bus-audit/`) and a copy of `$MAIN/tmp/plans` (`.../scratchpad/plans-copy/`), with `scripts/audit.py` from that scratchpad: `env -u COORD_AGENT_TOKEN -u COORD_AGENT_ID COORD_BUS_DIR=<bus copy> PLANS_COPY=<plans copy> uv run --quiet python -I <scratchpad>/scripts/audit.py`. It sets `plans.PLANS` to the copy and uses `reporting.standing` and `reporting.landed`, the same functions the page uses; landed pieces read main's commits at `1ec19d4`. Both runs printed the same and the bus copy's sha1 was unchanged.

```
## Pages
- claude-attribution: report blocked, open Decisions q5 (not done, so not Complete)
- harness: report working, open Decisions q2, q3 (not done, so not Complete)
- maintenance:bus-diagram: done (2026-11-01T05:10:37+00:00) because landed p1, p2; still open: Plan bus-diagram is still executing
- maintenance:direct-sean: done (2026-10-31T21:59:45+00:00) because landed p2; still open: nothing
- maintenance:server-jobs: done (2026-11-01T05:27:13+00:00) because landed p1, p2, p3, p4, p5; still open: nothing
- maintenance:throttle: done (2026-10-31T17:42:48+00:00) because landed p1, p2, p3, p4; results: History, LaunchAgent, Hard Limit, Soft Limit, Resolved for this Mac; still open: nothing
- architect:: done (2026-11-01T04:22:28+00:00) because results: Design commit; still open: nothing
## Plans marked done
- Plan throttle: done; system pieces landed p1, p2, p3, p4; not landed none
```

- `throttle`'s pieces have no Journal `landed` entries (they landed before Landing logged them); main's commits name all four, which is why `landed` reads both.
- No page is done or abandoned over an open Decision, so `effort_check` finds nothing today; a control with `q99` planted on the done `maintenance:throttle` in a third copy was found by it.

## Bring-up

`MAIN` is `/Users/seanodell/Development/repos/seanodell/coordinator`. Each step names the one agent that runs it.

1. **Land (Overwatcher).** `mcp__bus__land` with agent `web-page-done-open` and effort `maintenance:web-page`. It runs the tests, fast-forwards main, installs, pushes, and publishes the landed files.
2. **Restart the web server so it serves the new ops and page (Maintainer).** The server holds the bus and imported the old code: `mise -C $MAIN run coord -- web stop`, then `mise -C $MAIN run coord -- web start`. No tool changed, so no agent needs anything else; none is started, restarted, or resumed.
3. **Check the server and page (Maintainer).** `mise -C $MAIN run coord -- jobs` shows every job `running`, `ok: true`. Open the Web Page (or `curl` its `/state` with Sean's cookie, unchecked from a worker): `bus-diagram`'s head shows `Done because: landed p1, p2` and `Still open: Plan bus-diagram is still executing`, and its sidebar row ends `· 1 still open`.
4. **Correct the wrong ones (Overwatcher), each with an existing tool:**
   - `bus-diagram`: ask the Maintainer whether Plan bus-diagram is finished; if so mark the Plan done with `mcp__bus__plan_done` (slug `bus-diagram`), else the Maintainer records a working report with `mcp__bus__report_set` (effort `bus-diagram`, state `working`) naming what is left.
   - Effort `harness` q2, q3 and `claude-attribution` q5 are not shown as done; they wait on Sean in Your next step. If the work is over: `mcp__bus__force_close` (slug `harness`, id `q2`, then `q3`; slug `claude-attribution`, id `q5`) with a reason, then have the page report done or abandoned (`report_set` with effort set, as the Overwatcher may name any Effort token); an abandoned report would close them itself.
   - Then `mcp__bus__effort_check` on each done page (`maintenance:bus-diagram`, `maintenance:direct-sean`, `maintenance:server-jobs`, `maintenance:throttle`, `architect:`) shows no `latest report is done while Decisions are open` problem.
5. **Check the rule live (Maintainer).** With `maintenance:web-page` reporting working: `mise -C $MAIN run coord -- --maintenance web-page decide --about "done-open check" --context "rollout check, resolved at once"` posts `q<N>`; `mise -C $MAIN run coord -- --maintenance web-page report set --state done --summary "check"` is refused naming `q<N>`; `mise -C $MAIN run coord -- --maintenance web-page resolve q<N> --answer "rollout check"`; `mise -C $MAIN run coord -- --maintenance web-page report show` still shows the earlier working report.

## How it was tested without live state

- `mise run test`: 625 passed. New tests in `tests/test_reporting.py`: done refused on every kind of page while a Decision is open, answered or not, naming it; abandoned closing every Decision with its reason in `resolved`, the Journal, and the report; a Decision refused on a done or abandoned page until a working report; a chat question on a done page denied with why; the Maintainer's Stop hook naming the open Decision instead of demanding done; a Coordinator not told to report done over an answered unresolved Decision; `effort_check` finding an old case; `standing` and the rendered page (Done because, Still open, `· 4 still open`); landed pieces read from a temp git repo's `Plan <slug>, piece <id>` lines. `tests/test_phone_width.py` adds a done page with long landed pieces, results, a Hold, an open Decision, and an unfinished Plan, laid out in Chrome at 390px.
- Tests run on the private bus `tests/conftest.py` gives them; the trace and audit ran only on copies.

## Rollback

1. **Revert (Maintainer).** In a new worktree off main: `git revert --no-edit` each commit of this piece, newest first, then `mise run test`, and ask the Overwatcher to land that branch.
2. **Restart the web server (Maintainer).** `mise -C $MAIN run coord -- web stop` then `mise -C $MAIN run coord -- web start`, so the old ops and page are served again.
3. **State.** Nothing to undo: this piece writes state only through its ops, in the same shape as before (reports, pending, resolved, Journal). Decisions an abandoned report closed stay closed in `resolved` with their outcome; post one again with `decide` to reopen it.
