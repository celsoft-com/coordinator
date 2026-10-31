---
name: start-work
description: "Start work from any source: Jira ticket, GitHub issue, Linear task, email, message, or free text. Either kicks off a planning session or sets up a worktree and opens it in the user's editor."
---

# Start Work

Starting work forks on intent: either plan it here and now, or set up an isolated worktree and open it. The work description can come from any source.

## Flow

### 1. Identify the work

Accept work from any source:

| Source | Example input |
|---|---|
| Jira ticket | `ENG-123`, `ABC-456` |
| GitHub issue | `#123`, `github.com/org/repo/issues/123` |
| Linear task | `ENG-123`, a Linear URL |
| Free text | An email snippet, message, or description pasted by the user |

If the user hasn't provided enough to identify the work, ask.

### 2. Fetch details if possible

Use available tools to retrieve the title and description:

- **Jira** (`[A-Z]+-\d+` key format): `mcp__claude_ai_Atlassian__getJiraIssue`
- **GitHub issue** (number or URL): parse `owner/repo` from the URL (or ask if only a bare number was given), then run it through the `github` skill's org-aware wrapper: `<github-skill>/scripts/gh-org run <owner> -- gh issue view <number> --repo <owner>/<repo> --json title,body`
- **Other / free text:** use the user's input directly as the title; no fetch needed

If a fetch fails or the source can't be resolved, ask the user for the title.

### 3. Ask intent

Ask with `AskUserQuestion`:
- Header: "Intent"
- Question: "Start work on `<title>`: plan it here and now, or set up a worktree?"
- Options: "Plan here and now", "Set up a worktree"

The editor is not part of this question: it is settled in step 5, after the worktrees exist.

### 4. Generate the branch name

Build the slug from the title regardless of intent: it's needed for both paths:

1. Lowercase the title
2. Replace spaces and special characters with hyphens
3. Collapse consecutive hyphens to one
4. Strip leading/trailing hyphens
5. Prepend the ticket ID if one exists, then truncate so the full name stays under 60 characters

| Source | Branch name format |
|---|---|
| Jira | `ENG-123-add-user-auth-flow` |
| GitHub issue | `123-add-user-auth-flow` |
| No ticket | `add-user-auth-flow` |

If the title yields an empty slug after processing, use the bare ticket ID or ask the user for a short description.

### 5. Branch on intent

**Plan here and now:**
1. Use the fetched title and description to seed the context.
2. Begin the `plan` skill.

**Set up a worktree:**

The on-disk layout and the tasks that build it belong to the `git-workflow`
skill: read its **Repo layout** section. In short: clones live at
`$DEVELOPMENT_ROOT/repos/<org>/<repo>`, worktrees at
`$DEVELOPMENT_ROOT/worktrees/<branch>/<org>/<repo>`, and the branch directory holds the
whole set. Drive it with that skill's three tasks, run by path:

```bash
mise run <git-workflow-skill>/mise-tasks/repo-list
mise run <git-workflow-skill>/mise-tasks/clone <org> <repo>
mise run <git-workflow-skill>/mise-tasks/worktree-add <src> <branch>
```

Below, **workspace** always means a Herdr workspace: never the branch directory.

1. Identify the `org/repo`(s) this work touches:
   - GitHub issue: already known from the issue URL/number, no further work needed.
   - Jira / Linear / free text: scan the fetched title and description for `org/repo`-shaped mentions (e.g. `` `Acme-Apps/web-app` ``). If exactly one distinct repo is found, use it without asking.

   If none or more than one are found, ask, but list the clones the user already has
   rather than making them recall a name:

   ```bash
   mise run <git-workflow-skill>/mise-tasks/repo-list
   ```

   Print that list verbatim, as `org/repo` lines, then ask with `AskUserQuestion`
   (`multiSelect: true`, since a change can span an app and its infra repo). Options cap at
   four and there are usually more clones than that, so the printed list is what shows them
   all; the options are the best matches from it, ranked by keyword overlap with the title.
   The user picks another off the list, or names an uncloned repo, through the automatic
   "Other". Always display `org/repo`: never a bare repo name, and never a filesystem path.
2. **Dev-env branch check:** specific to `Acme-Apps/web-app` and `Acme-Apps/web-infra`: pushing a branch named `env/<username>/...` to either of these two repos auto-deploys it to that developer's environment. If any identified repo is one of these two, ask with `AskUserQuestion`:
   - Question: "Should this branch deploy to your developer environment automatically when you push?"
   - Options: "Yes: deploy to my dev env", "No: regular feature branch"

   If yes, replace the branch name from step 4 with `env/<username>/<branch>`, where `<username>` is `git config user.name` lowercased to first name only (e.g. `env/sean/PROJ-7734-remove-terraform-from-web-app`). Use this same branch name for every repo in the worktree set, not just the web ones.
3. For each identified `org/repo`:
   - `repo_path=$(mise run <git-workflow-skill>/mise-tasks/clone <org> <repo>)`
   - `worktree_path=$(mise run <git-workflow-skill>/mise-tasks/worktree-add "$repo_path" <branch> [base])`

   `worktree-add` takes the *source checkout*, not an `<org> <repo>` pair: it reads
   org/repo back off that checkout's `origin` URL to work out where the worktree goes. So
   run `clone` first and feed it the path it printed.

   Both tasks print exactly the resolved path on stdout (see that skill's **Layout
   tasks**): capture it into a variable rather than re-typing
   `$DEVELOPMENT_ROOT/repos/<org>/<repo>` or `$DEVELOPMENT_ROOT/worktrees/<branch>/<org>/<repo>`
   yourself. Keep both paths per repo; [Opening the worktrees](#opening-the-worktrees) needs
   each pair.

   **Base branch.** Omit it and the branch is created off the repo's default, which by design
   is `main`. Some repos require a different base: a release train, a long-lived integration
   branch. After cloning, check the repo's `CLAUDE.md` and `CONTRIBUTING.md` for a stated
   rule: if exactly one base is named, pass it and say which and why. If the sources
   disagree, or the ticket implies a base that contradicts them, ask with `AskUserQuestion`
   rather than picking. See the `git-workflow` skill's **Choosing the base**.

   Then set the repo's git identity: see the `git-workflow` skill. If `clone` fails on auth or permission, run the `setup-org-key` skill for that org and retry.
4. **Open the worktrees:** see [Opening the worktrees](#opening-the-worktrees) below.
5. Report what was opened: the workspace file path for VS Code, or the workspace labels for Herdr.

## Opening the worktrees

### Determine the environment

Detect before asking. The environment is usually already knowable:

```bash
test "${HERDR_ENV:-}" = 1        # inside Herdr
test "${TERM_PROGRAM:-}" = vscode # inside a VS Code integrated terminal
```

- **Exactly one check passes:** use that environment. Do not ask; the user is telling you
  by where they are running.
- **Neither passes, or both pass:** ask with `AskUserQuestion`. Both can pass at once: a
  VS Code integrated terminal running inside Herdr sets both variables. That is a tie, not
  a signal, so ask rather than picking the first one that matched.
  - Header: "Open in"
  - Question: "Open the worktree(s) in VS Code or Herdr?"
  - Options: "VS Code", "Herdr"

**Neither environment is the default.** Do not mark either option as recommended, and do
not treat the order they appear in (in the question above, the table below, or the two
sections after it) as a preference. It is alphabetical. When you cannot tell where the
user is, ask; never assume.

**Never substitute one for the other.** If the chosen or detected environment's command is
missing, `herdr` or `code` not on PATH, do not silently open the other one. The worktrees
already exist and are safe; nothing is lost by stopping to ask. Say which command is missing,
then ask with `AskUserQuestion`:

- Header: "Missing"
- Question: "`<command>` is not on PATH. How do you want to open the worktree(s)?"
- Options: "Open in <the other environment>", "Just print the paths", "Install `<command>` first"
- No recommended option here either: the user picks.

Report the paths either way, so the user can open them by hand whatever they choose.

The two open the set differently, so the choice is not cosmetic:

| | What opens |
|---|---|
| VS Code | **One** window covering every repo worktree at once, via a `.code-workspace` file in the branch directory |
| Herdr | **One workspace per worktree**, each rooted in that single repo |

### VS Code

Read the `vscode` skill first. It is the authority on opening VS Code, the same
way `herdr` is below. This skill only hands it the worktree paths created above;
it does not run `code` itself.

Give it one workspace file covering the whole set, placed in the branch directory:

```bash
uv run "<vscode-skill>/workspace-open.py" \
    "$DEVELOPMENT_ROOT/worktrees/<branch>/<branch-safe>.code-workspace" \
    "$DEVELOPMENT_ROOT/worktrees/<branch>/<org>/<repo>" ...
```

One window covers every repo worktree in the set, because the layout is branch-first. Pass
each worktree as a separate folder argument rather than the branch directory alone, so the
window lists the repos by name.

### Herdr

Read the `herdr` skill first, including how to open a worktree so it links back
to its source repo instead of showing up unrelated in the space view. It is the authority on
the command itself, and requires re-verifying it against the installed binary.

For **each** `(repo_path, worktree_path)` pair captured in step 3, one workspace, rooted in
that worktree, opened per `herdr`'s worktree-opening guidance, labeled `<repo>`
(`<org>/<repo>` only if two repos in the set share a name), with `--no-focus`.

- **One pane each.** A new workspace opens with a single pane. Leave it that way: do not
  split it, add panes, or start an agent in it. The user drives it from there.
- **Focus the first.** Open with `--no-focus`, then `herdr workspace focus <id>` on the first
  one so the user lands somewhere deliberate rather than on whichever was opened last.
