# Rollout Plan: roles, piece C (DESIGN.md gap 12)

**What it does to the live system.** Briefs and opening messages carry only the Task; the start hooks (piece B) are the one way an agent gets its role.

- **Starts.** `cli.spawn` takes no brief: its opening message is the Task alone, and the Roster entry records no `brief`. The Maintainer (`MAINTAINER_TASK`), a Harness Agent (`harness.kickoff`), and an Architect (its Task, or `architect.MEETING`) start with no role text. A Planner's opening is its Plan line and Sean's opening words, without roles/planner.md; `plan resume` no longer says to reread roles/planner.md. A Rotation's brief keeps the Orders and Handoff Note but no longer inlines the agent's brief or `agents.AGENT_RULES` (removed; roles/repo.md holds the same rules). A Quality Agent's opening says to run the improve-codebase-architecture skill by its role file, roles/quality.md, instead of inlining it.
- **CLI and bus MCP tools.** `spawn`, `attach`, and `work start` lose `--brief`; the MCP tools `spawn`, `attach`, and `work_start` lose `brief`, so a call still passing it is refused as an unknown argument. `new --brief`, `launch --brief`, and `plan new --brief` stay: they are Sean's opening words, which are Task.
- **Deleted.** `.claude/skills/coordinate/` and `.claude/skills/overwatch/` (already folded word for word into roles/coordinator.md and roles/overwatch.md; checked by diff before deleting), and the old Review Agent briefs `roles/code-quality.md` and `roles/security.md` (a Review Agent gets `roles/review.md` plus `roles/review-<angle>.md` from its hooks). Their `routing.FILE_RULES` entries go too. No Install Manifest item placed any of them.
- **Recall.** `recall.context` skips a Roster entry's `brief` whose file is gone, so a Review Agent enlisted with `roles/security.md` or `roles/code-quality.md` never breaks its compaction hook.
- **Docs.** CLAUDE.md, GLOSSARY.md, roles/coordinator.md, roles/maintainer.md, and roles/overwatch.md name role files instead of the skills and briefs. DESIGN.md is the Architect's and is untouched.
- **Running agents.** A running agent keeps what it started with. A Coordinator or Overwatcher that loaded a skill keeps it in context; its next start, resume, or compaction gives it the role file (piece B). A spawned agent whose settings predate piece B and whose brief was `roles/security.md` or `roles/code-quality.md` gets no role at its next compaction until its next start (bring-up step 4 checks for one).
- **Bus and routing.** `routing.py` is a bus file, so this Landing records one Diagram Debt. The `files` notice tells the Overwatcher, Coordinators, the Maintainer, and Planners to reread CLAUDE.md, GLOSSARY.md, and their changed role files.

**Guards kept.** `spawn` still refuses a start with no Task before anything is set up; every slot, Soft Limit, and setup check is unchanged. Only the brief text left the opening message.

**State migration.** None: no bus state or `tmp/` file changes shape. Old Roster entries keep their `brief` field, read only by recall, which now skips one whose file is gone.

**Bring-up.**

1. Overwatcher: `land` with `effort maintenance:roles`, `agent roles-c`, `head <approved head>`.
2. Maintainer: `mcp__bus__run_list` with `live: true`, wait until no run is live, then `mise run coord -- web restart` from the main checkout, so the server runs the new `spawn` and its tools lose `brief`, and every open Session gets `notifications/tools/list_changed` (unchecked from a worker Session, which may not touch the live server).
3. Maintainer: check an open Session got the new tools: the `mcp__bus__spawn` tool's schema in its own Session no longer lists `brief`.
4. Maintainer: find any Roster entry still naming a deleted brief, from the main checkout: `jq '[.. | objects | select(.brief? == "roles/security.md" or .brief? == "roles/code-quality.md") | .brief] | length' tmp/bus/state.json`. For each running one (`mcp__bus__status` on its Effort), tell its lead; it needs no action unless its Session predates piece B, in which case it gets its role at its next start.
5. Maintainer: after the next `work_start`, the new worker's first reply (`mcp__bus__brief` on it) shows it knows its role, which reached it only from its start hooks, and its Task.
6. Maintainer: `mcp__bus__failures` shows nothing new, and `mcp__bus__diagram_debt` lists the debt for `routing.py`.

**Tested without live state.** `mise run test` in the worktree, 813 passed after rebasing onto main at 22345e1. tests/test_roles.py checks the skills and old briefs are gone, `cli.spawn` has no `brief`, the CLI refuses `--brief` on `spawn`, `attach`, and `work start`, the MCP actions have no `brief`, every role file still routes to exactly its role, and recall skips a deleted brief (with or without part hooks) while still giving an on-disk brief to a Session from before the part hooks. tests/test_workers.py, test_harness.py, test_architect_agent.py, test_plans.py, test_quality.py, test_rotate.py, and test_workqueue.py check each opening message is the Task alone and no Roster entry records a brief. Every test runs on the test bus and a temp `tmp/`; nothing ran against the live bus or the main checkout.

**Rollback.** Maintainer, in a worktree off main: `git revert --no-edit <the landed hashes, newest first>`, land it as usual, then `mise run coord -- web restart` as in step 2. No state to restore: Roster entries made in between have no `brief`, which the reverted code treats as none (their role still comes from the part hooks).
