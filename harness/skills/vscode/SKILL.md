---
name: vscode
description: "Open a repo checkout, a start-work worktree, or a PR review worktree in VS Code: writes and opens a .code-workspace file, keeps it out of git, and gives it a stable title-bar color. Use whenever a checkout, worktree, or set of worktrees needs to be opened in VS Code."
verified: 2026-08-11
---

# VS Code

Opens local checkouts in VS Code. `git-workflow` owns where a checkout lives and `start-work` owns what branch or worktree it is on; neither knows anything about this skill. This skill is the one that reaches into them when it needs a checkout to exist, then opens it.

Assume `git`, `mise`, `uv`, and the `code` CLI are installed; if one is missing, react per the `skill-dependencies` skill (never precheck).

## When this skill runs

- **After `start-work` sets up a worktree.** `start-work` stops once it reports the worktree path(s) it created; if the user also wants an editor opened, take those reported paths and open them here (Step 2 below): no need to reclone or re-add anything.
- **After a PR-review flow sets up a PR worktree.** Same idea: it hands off a worktree path plus its review-notes file to open here.
- **Standalone, given just an `org/repo`.** When nothing has set up a checkout yet, this skill ensures one exists itself, using `git-workflow`'s own tasks (Step 1 below), before opening it.

## Step 1: Ensure a checkout exists (standalone case only)

Skip this step if the caller already has worktree/checkout paths in hand (the `start-work` and PR-review cases above).

The `git-workflow` skill owns the on-disk layout and the only implementation of it. Call its tasks by absolute path rather than re-deriving the convention:

- **Just the main clone:** `mise run "<that skill's dir>/mise-tasks/clone" <org> <repo>`. Ensures `repos/<org>/<repo>`.
- **A branch worktree:** `mise run "<that skill's dir>/mise-tasks/worktree-add" <src> <branch>`, where `<src>` is a path to any checkout of the repo: the clone path `clone` printed, or a linked worktree. It reuses a local branch, else tracks `origin/<branch>`, else branches from `origin/HEAD`, and lands at `worktrees/<branch>/<org>/<repo>`. Both org/repo and the destination are derived from the source's `origin` URL, not passed.

See `git-workflow` for the layout itself and `start-work` for branch-naming rules if a new branch is being created here rather than handed off.

## Step 2: Open in VS Code

`<this skill's dir>` is the folder containing this `SKILL.md`. Use `workspace-open.py` for every case:

```
uv run "<this skill's dir>/workspace-open.py" [--no-open] <ws-file> <folder>... [-- <extra-file>...]
```

- `<ws-file>`: the `.code-workspace` path. Place it in the highest folder specific to the thing being opened: inside the checkout itself for a bare main clone (`<dest>/<repo>.code-workspace`); at the branch or PR wrapper folder when one or more repo worktrees sit under it (a sibling to the checkout(s), e.g. `~/Development/worktrees/<branch>/<branch-safe>.code-workspace`).
- `<folder>...`: every folder the workspace should cover (one repo, or every repo worktree under a branch).
- `-- <extra-file>...`: optional files to open as tabs (e.g. a PR review's `REVIEW_NOTES.md`).
- `--no-open`: write the file without opening a window. Rarely needed; only for pre-creating a workspace before it's actually time to open it.

The script also ensures `*.code-workspace` is in git's global excludes file (never a tracked per-repo `.gitignore` edit) and preserves a stable per-workspace title-bar color across re-runs.

Report the workspace file path that was opened.
