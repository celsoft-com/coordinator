# Rollout Plan: roles, piece E (CLAUDE.md slims)

Docs only: CLAUDE.md drops instructions that belong to one role, each already in that role's file, and roles/coordinator.md now states the permission-prompt standing order itself.

- **What moved:** the Maintainer's Rollout Plan duties, bring-up, Failure Record entries, Holds for waiting Efforts, and design Review Agents (roles/maintainer.md items 5, 11 to 18); workers' live-state rules (roles/maintenance.md items 5, 6); the Architect asking Sean before `architect_end` and its not-built marks (roles/architect.md items 8, 18); the Coordinator's approval of permission prompts (roles/coordinator.md, Events item 1).
- **State:** none.
- **Bring-up (Maintainer):** none needed; Landing's `files` change tells every running agent in this repo to reread CLAUDE.md and every running Coordinator to reread roles/coordinator.md.
- **Tested:** `mise run test` in this worktree, no live state touched.
- **Rollback (Overwatcher asks the Maintainer):** a worker reverts the commit on a branch and it lands as usual.
