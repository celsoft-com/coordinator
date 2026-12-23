---
name: git-workflow
verified: 2026-12-20
description: "MUST READ before starting work that edits files in a git repo, and before any git commit, git add, git push, git clone, or git worktree add. Covers per-repo git identity (never global), committing as work happens without asking, conventional commit format, staging rules, the unpushed-commit summary and approval before every push, and the on-disk repo/worktree layout every other skill defers to."
---

# Git Workflow

## How Claude commits

Claude commits as it works, without asking. Pushing is the only step that asks.

### Committing

Commit each logical change as soon as it is complete, so the history records the work as
it happens instead of one large commit that mixes unrelated changes.

1. **Check git identity.** `git config --local user.email`: one read. Non-empty means proceed; empty means resolve it per [Git identity](#git-identity-per-repo-never-global) first.

2. **Stage** specific files with `git add <files>`. Never `git add .` or `git add -A`.
   - **Only this change.** Stage the files of the change just finished; anything unrelated is its own commit.
   - **Only your edits.** Never stage changes you did not make; the user's uncommitted work stays untouched.

3. **Author the message.** Write a conventional-commit message (format below) with the Write tool to a scratch file, called `<message-file>` below. Never pass the message as a command-line argument; always use `-F`.

   **Use your agent's session scratch directory if it has one.** Claude Code puts a
   scratchpad path in your prompt for exactly this, and it is outside the working copy, so
   nothing is written into the repo. The path is only in the prompt text: there is no
   environment variable for it, so a script cannot look it up. Write the file yourself.

   **Otherwise use git's own directory**, which every repo has:

   ```bash
   git rev-parse --absolute-git-dir
   ```

   Write the message to `<that path>/commit-msg`. Git never tracks anything inside that
   directory, so no `.gitignore` or global excludes rule is needed, and it works the same in
   a clone and in a worktree. Do not write to `.git/commit-msg` literally: in a linked
   worktree `.git` is a file, not a directory, and the write fails.

   Do not choose some other directory outside the working copy, `/tmp` included. A sandbox
   often refuses to write there, and the commit then stops half-finished.

4. **Validate** (warn, don't block):
   - Subject must match `type(scope): description`: e.g. `feat(auth): add OAuth flow`
   - Subject line is 72 characters or fewer
   - A blank line must separate subject from body

5. **Commit** with `git commit -F <message-file>`. No approval prompt.

6. **Report** the short SHA and subject in one line.

Committing never pushes.

### Pushing

An agent Coordinator started never pushes itself: its Runbook lands its work (Coordinator's land Runbook, after the user's approval on a gated issue), and it sends `push` on its bus tool (`send`) to push its branch without landing.

Offer a push when the work is ready to share, or when the user asks for one. Even when
the user says "push" in chat, show the summary and ask; the prompt exists so they see what
leaves the machine.

1. **List what would be pushed:**

   ```bash
   mise run <skill>/mise-tasks/unpushed
   ```

   It fetches, picks the push target (the default branch in a linked worktree, otherwise
   the upstream or the default branch), and prints every commit not on it, oldest first,
   with full messages. Zero commits means there is nothing to push; say so and stop.

2. **Relay every message** in chat, oldest first, each as a markdown blockquote with the
   short SHA and subject on the first line and the body bullets below it. Do not summarize
   or drop any.

3. **Get approval** with one question (see [Asking](#asking)):
   - Header: "Push"
   - Question: "Push these N commits to `<target>`?"
   - Options: "Push (Recommended)", "Don't push"

4. **Act on the answer:**
   - **Push, in a clone:** `git push -u origin HEAD`
   - **Push, in a linked worktree:** this means land it on the default branch; see [Push from a worktree](#push-from-a-worktree)
   - **Don't push:** stop; the commits stay local

### Push from a worktree

In a linked worktree (`git rev-parse --git-dir` differs from `--git-common-dir`), a push
means: fast-forward the default branch to the worktree's branch, and push the default
branch.

1. **Find the default branch:** `git symbolic-ref --short refs/remotes/origin/HEAD` (strip
   `origin/`). Call it `<main>`.
2. **Sync it:** `git fetch origin <main>`, then fast-forward the local `<main>` to
   `origin/<main>` if it is behind.
3. **Check it fast-forwards:** `git merge-base --is-ancestor <main> HEAD`. If not, stop and
   ask; never rebase, merge, or force on your own.
4. **Fast-forward `<main>`.** If it is checked out in another worktree (`git worktree list`),
   run `git -C <that path> merge --ff-only <branch>` there. Otherwise
   `git branch -f <main> HEAD`.
5. **Push:** `git push origin <main>`. The worktree branch itself is not pushed.
6. **Report** that `<main>` on origin now points at the worktree's `HEAD`.

## Asking

Where this skill asks the user something, ask with `AskUserQuestion`. An agent Coordinator
started has no such prompt: it asks as a question in your Runbook (`step`, a Wait with
`for: "answer"`, its options the choices).

## Git identity (per-repo, never global)

Every repo carries its own `user.name` / `user.email`; there is no global identity. A repo can then never silently commit under the wrong account: it fails loudly instead.

The commit flow's check is one config read. Everything else here is the empty-value path, and the machine-level part is a one-time setup documented in the `github` skill under *Git identity setup*.

```bash
git config --local user.email                    # set? done, commit
<github-skill>/scripts/gh-org apply              # empty? resolve from origin's org and write it
```

`gh-org apply` maps `origin` → org → GitHub account → cached name/email, and writes both to the repo's `--local` config. Report the account it used, so a wrong mapping is visible.

In a repo Coordinator keeps, the check always finds the identity set: Coordinator writes the org's account (`github.user`), name and email into the repo's own config, which its worktrees share. Git signs in over HTTPS through Coordinator's credential helper as that account; there is no SSH key. Never change those values there; the org's account is the user's, in Coordinator's Settings, GitHub. For a clone Coordinator doesn't keep, `gh-org apply` sets the identity.

When `apply` fails:

1. **`IDENTITY: NONE`:** the account has no cached identity. Ask (see [Asking](#asking)) which name and email to use for account `<account>`, offering any other cached addresses (`gh-org doctor`) plus "Other". Then cache it and retry:
   ```bash
   <github-skill>/scripts/gh-org set-identity <account> "Full Name" you@example.com
   <github-skill>/scripts/gh-org apply
   ```
2. **No `origin` remote** (fresh `git init`, local-only repo): there is no org to resolve, so ask the user which name and email to use and set `--local` values by hand. Nothing is cached; there is no account to key it on.
3. **No account has access to the org:** that is an auth problem, not an identity one. See the `github` skill.
4. **Never guess silently.** A wrong address is baked into every commit that follows.

Rules that hold everywhere:

- **Always `--local`.** Never `git config --global user.name|user.email`, and never `git commit --author` as a workaround.
- **Always read with `--local`.** Plain `git config user.email` falls back to global/system and hides a missing local value.
- **Set it at creation time.** Run `gh-org apply` right after any `git clone` or `git init`, including clones made by this skill's `clone` task, before the first commit.
- **Worktrees inherit.** `git worktree add` shares `.git/config` with the main clone, so a worktree needs no separate identity.

Failure signature when a repo has no identity:

```
Author identity unknown
*** Please tell me who you are.
```

Fix it with `gh-org apply`, never by setting a global.

## Conventional commit format

```
type(scope): short description

- succinct bullet describing one change
- another bullet, one point per line
```

Rules:
1. Types: `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `style`, `perf`, `build`, `ci`. Scope is optional: omit the parentheses if unused.
2. Subject line is 72 characters or fewer, no trailing period.
3. Exactly one blank line between subject and body.
4. Body is required, written as bullet points (`- item`): one point per line. No prose paragraphs.
5. No co-author or attribution lines.
6. Work tracked by an issue ends the body with its reference, `Refs #N` or `Closes #N`; the
   `ticketing` skill says which.

## Repo layout

This skill owns the on-disk layout for clones and worktrees. Every other skill defers to
it rather than restating a path.

```
$DEVELOPMENT_ROOT/
  repos/
    <org>/<repo>/               # clones
  worktrees/
    <branch>/<org>/<repo>/      # worktrees, branch-first
```

- **Root is `DEVELOPMENT_ROOT`**, defaulting to `~/Development`. Read the variable; never
  hardcode the default anywhere but the one fallback in `mise-tasks/_lib.sh`.
- **Branch-first worktrees.** Every repo touched by one branch is in a single directory,
  so one editor window covers the whole set. This skill owns the paths only, not how they are
  opened.
- **Slashes nest literally.** `env/alex/PROJ-1234/web/app` is a real path,
  so the branch/org boundary cannot be recovered from it. Read the branch back with
  `git -C <dir> branch --show-current`, never by parsing.

### Layout tasks

Three idempotent mise tasks in this skill's `mise-tasks/` are the only implementation of
the layout. Run them by **absolute** path: a bare relative path is read as a task name and
fails. This works from any directory and needs no mise config in the target repo:

```bash
mise run <skill>/mise-tasks/repo-list
mise run <skill>/mise-tasks/clone <org> <repo>
mise run <skill>/mise-tasks/worktree-add <src> <branch> [base]
```

- **`repo-list`:** prints every clone under `repos/` as one `org/repo` per line, nothing
  else, so it pipes straight into a prompt. Ask it rather than globbing the path yourself.
  A directory whose `.git` is a *file* is a linked worktree, not a clone, and is skipped.
- **`clone`:** clones `https://github.com/<org>/<repo>.git` into `repos/<org>/<repo>`. On a
  Coordinator machine git signs in through Coordinator's credential helper as the org's account.
  Off Coordinator, a machine that signs in with per-org SSH keys rewrites
  `https://github.com/<org>/` to its SSH alias with `url.<alias>:<org>/.insteadOf`, and the
  task follows it.
- **`worktree-add`:** adds a worktree at `worktrees/<branch>/<org>/<repo>`: reuses a local
  branch if one exists, else tracks `origin/<branch>`, else creates the branch off a base.

**`worktree-add` takes a source checkout, never an `<org> <repo>` pair.** There is no second
form. `<src>` is a path to any checkout of the repo: a clone, or one of its linked worktrees,
which resolves to the main checkout since the two share every ref. The destination is derived,
not passed: `org/repo` comes from parsing `remote.origin.url` (ssh aliases like
`git@github.com-acme:org/repo.git` included), so **the source does not have to live under
`repos/<org>/<repo>`**: a checkout anywhere on disk still lands its worktrees with the rest of
that branch's set. A checkout with no remote at all falls back to its own directory and parent
as `repo` and `org`.

`clone` and `worktree-add` report and exit 0 when the target already exists. Run `gh-org apply` after `clone`:
see [Git identity](#git-identity-per-repo-never-global).

**Capture the path from the task; never reconstruct the convention.** Human-readable
progress (`✓`, `•`, `!`) prints to stderr. The *only* stdout line, on every exit path
including "already exists", is the resolved path, so a caller does
`dest=$(mise run <skill>/mise-tasks/worktree-add <src> <branch>)` and gets exactly
that path, with no risk of it drifting from what this skill actually wrote to disk. Any
other skill that needs a repo or worktree path takes it from here rather than restating `repos/<org>/<repo>` or
`worktrees/<branch>/<org>/<repo>` itself.

If `clone` fails on auth or permission, see [Credential errors](#credential-errors-on-push-or-clone).

#### Choosing the base

**The base is the repo's default branch, and by design that is `main`.** Omit the third
argument and it resolves `origin/HEAD`; if that cannot be resolved the task **fails** rather
than assuming `main`, because branching off the wrong commit reports success exactly as
loudly as branching off the right one.

Some repos require branching off a non-default branch: a release train, a long-lived
integration branch, a per-environment base. Pass it as the optional third argument:

```bash
mise run <skill>/mise-tasks/worktree-add "$repo_path" feat/x release/24.04
```

- **`origin/<base>` wins over a local `<base>`** of the same name; a stale local copy is the
  likelier mistake.
- **An unresolvable base is a hard error**, never a silent substitution of the default.
- **A base is ignored, with a warning, when the branch already exists** locally or on origin.
  Where it came from is already settled, and a caller who passed one believes it is taking
  effect.
- **New branches are created `--no-track`.** Branching off a remote-tracking ref otherwise
  sets that ref as upstream (`branch.autoSetupMerge`), so a later bare `git push` would
  target the base branch. Set the upstream on first push instead:
  `git push -u origin <branch>`.

## Cloning a repository

When the user hands over a URL rather than an `<org>/<repo>` pair:

1. **Parse the URL.** Accept any GitHub URL form:
   - HTTPS: `https://github.com/<org>/<repo>` or `https://github.com/<org>/<repo>.git`
   - SSH: `git@github.com:<org>/<repo>.git`

2. **Confirm the destination.** Ask (see [Asking](#asking)):
   - Header: "Clone path"
   - Question: "Where should `<repo>` be cloned?"
   - Default option: the standard layout path, `$DEVELOPMENT_ROOT/repos/<org>/<repo>`
   - "Other" lets the user type a custom path

3. **Clone.**
   - **Standard path:** run the layout task, which clones over HTTPS and handles the parent
     directory and the already-cloned case:
     ```bash
     mise run <skill>/mise-tasks/clone <org> <repo>
     ```
   - **Custom path:** clone by hand, over HTTPS, as the task does:
     ```bash
     mkdir -p <parent>
     git clone https://github.com/<org>/<repo>.git <path>
     ```

4. **Set identity immediately:** see [Git identity](#git-identity-per-repo-never-global).
   A fresh clone has none, by design.

5. **Credential failure.** If the clone fails with an authentication or permission error,
   see [Credential errors](#credential-errors-on-push-or-clone).

6. **Stop on no.** If the user declines or provides no path, stop.

## Credential errors on push or clone

Any time `git push` or `git clone` fails with an authentication or permission error, the account git signs in with can't reach that org's repo. On a Coordinator machine that is the org's account in Coordinator's Settings, GitHub: tell the user (an agent Coordinator started sends `message` to the user), and never change git's credential helper or remotes. Elsewhere, tell the user; on a machine that uses per-org SSH keys, suggest an ed25519 key for the org, uploaded to their GitHub account, with an SSH host alias and a `url.<alias>:<org>/.insteadOf` rewrite so later commands use it automatically. Never generate or upload a key without their approval.
