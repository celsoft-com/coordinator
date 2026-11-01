# Rollout Plan: roles, piece A (DESIGN.md gap 12)

**What it does to the live system.** Adds six role files (roles/overwatch.md, roles/coordinator.md, roles/repo.md, roles/review.md, roles/review-code-quality.md, roles/review-security.md) and tests/test_roles.py. No code reads them yet: no launch, hook, brief, skill, or bus state changes. The coordinate and overwatch skills, and the old briefs roles/code-quality.md and roles/security.md, stay in use until pieces B and C.

**State migration.** None; no bus or tmp/ state is touched.

**Bring-up.**

1. Overwatcher: `land` with `effort maintenance:<slug>`, `agent roles-a`, `head <approved head>`.
2. Maintainer: nothing to restart. Landing routes the new roles/*.md files to running Review Agents through `routing.FILE_RULES` (`roles/*.md`), a harmless re-read notice; check `mcp__bus__failures` shows nothing new.

**Tested without live state.** `mise run test` in the worktree (774 passed); moving roles/repo.md away makes `test_every_agent_table_row_has_a_role_file` fail naming it.

**Rollback.** Maintainer, in a worktree off main: `git revert <landed commit>`, then land it as usual. No state to restore.
