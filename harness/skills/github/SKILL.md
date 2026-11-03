---
name: github
verified: 2026-09-03
description: "MUST READ before running any `gh` command that touches a repo, PR, or issue: several GitHub accounts are logged in at once, and this routes each command to the account that has access to the target org. Also covers stacked pull requests, verifying GitHub features against the live API rather than memory, installing `gh` via Homebrew when it is missing, and adding an account when auth fails."
---

# GitHub CLI (`gh`), org-aware

The machine has **more than one GitHub account logged into `gh`** (a personal one, one per company org). Only one is "active", and it is whichever was switched to last: so a bare `gh pr create` regularly runs as the wrong identity and fails with a confusing *"Could not resolve to a Repository"*.

The fix is per-command, not global: this skill's `scripts/gh-org` picks the account for the **target org** and injects that account's token as `GH_TOKEN` for one invocation. Nothing global is switched, so parallel sessions on different orgs don't fight.

Companion skills: `setup-org-key` wires the **SSH/git** side (push, clone) per org. This wires the **API** side (`gh`). They're independent: having one set up says nothing about the other. `git-workflow` owns commit rules, per-repo identity, and the on-disk repo/worktree layout.

## Agents on the coordinator bus

An agent the coordinator bus started may only read with `gh`: `run view` (`--log-failed` for a failed
check's log), `run list`, `run watch`, `pr view`, `pr checks`, `pr diff`, `pr list`, `issue view`,
`issue list`, `workflow view`, `workflow list`, `repo view`, bare or as `gh-org run [<org>] -- gh ...`
for another org's account. Every write, and `gh api`, is denied. The bus does its GitHub work:
`land` opens or updates its PR, `github` reads the PR's state, checks and comments, and the bus
messages it reviews, failed checks and the merge. The rest of this skill is for Sean's own sessions.

## The rule

Anything that touches a repo, PR, issue, run, or org goes through:

```bash
<skill>/scripts/gh-org run [<org>] -- gh <args>...
```

Omit `<org>` inside a git repo: it is parsed from the `origin` remote. Pass it explicitly when outside a repo or when targeting another org.

Bare `gh` is fine only for account-agnostic commands: `gh --version`, `gh auth status`, `gh auth login`.

**Never `gh repo clone`.** It writes into the current directory and ignores the on-disk layout. Cloning belongs to the `git-workflow` skill: read its **Repo layout** section and run its `clone` task, which places the repo correctly and uses SSH so the org keys apply.

Examples:

```bash
scripts/gh-org run -- gh pr create --fill                       # org from the remote
scripts/gh-org run -- gh pr list --state open
scripts/gh-org run -- gh pr checks
scripts/gh-org run Widgetco -- gh issue view 42 --repo Widgetco/nexus --json title,body
scripts/gh-org run seanodell -- gh repo list --limit 20
```

The script prints `gh-org: running as '<account>' for org '<org>'` to stderr: quote that account when reporting to the user, so they know which identity acted.

## GitHub ships faster than your knowledge

Your training cutoff is older than GitHub's release cadence, so a feature you don't remember is more likely new than nonexistent. Assume that by default.

**When the user names a GitHub capability, verify before building anything.** Stacked PRs, merge queues, rulesets, sub-issues, Projects, auto-merge: check whether it exists as a first-party feature *before* hand-rolling an equivalent:

```bash
gh <thing> --help                 # is there a built-in command?
gh extension list                 # is it an extension you don't have?
scripts/gh-org run -- gh api repos/<org>/<repo>/pulls/<n> | jq 'keys'   # does the object carry its fields?
```

Then check https://github.blog/changelog for anything newer than you remember. If the feature exists and you were about to build a manual substitute, say so and let the user choose: don't quietly ship the substitute.

**A user correcting you on a matter of fact is a signal to go verify, not to argue.** If they say "that's a feature now" and you believe otherwise, check before replying. Producing more evidence for your existing answer is the failure mode.

## Never claim a first-party feature is in use without reading it back

Doing something that *resembles* a feature is not using it. Chaining base branches by hand is not a stack; a label named "merge queue" is not a merge queue.

Before telling the user a GitHub feature is active, query the object and show the field that proves it. If the field is absent, say the feature is not in use and name what you actually did instead. This applies to your own prior work in the session: re-check rather than trusting what you said earlier.

## Stacked pull requests

First-party since 2026-07-30 (public preview). A stack is real GitHub state, not a base-branch convention.

**Identifying one:** a stacked PR carries a `stack` object in the REST payload (stack number and size, plus the PR's position and base); GraphQL exposes read-only `stack` and `stackEntry` fields on `PullRequest`. No `stack` key means it is not a stack, whatever the base branch says:

```bash
scripts/gh-org run -- gh api repos/<org>/<repo>/pulls/<n> --jq 'has("stack")'
```

**Requirements:** `gh` 2.90.0+, git 2.20+, and the extension:

```bash
gh extension install github/gh-stack
```

**Working with a stack:**

| Command | What it does |
|---|---|
| `gh stack init` | Creates the tracking entry and the first branch |
| `gh stack add <branch>` | Adds a branch to the stack |
| `gh stack add -Am "<message>"` | Stages, commits, and creates the next branch in one step |
| `gh stack push` | Pushes every branch in the stack |
| `gh stack submit` | Opens the PRs and links them as a stack on GitHub |
| `gh stack view` | Branches, PR links, statuses, and each branch's latest commit |

**Merging** is atomic across the stack (the whole group merges, or enters the merge queue, or none of it does) and requires the asynchronous merge endpoint rather than the legacy synchronous one.

**Rebasing** is handled for you: trigger a server-side cascading rebase from the PR, or run it locally through the extension. Don't hand-rebase each branch.

**Converting PRs that already exist needs no rebuild.** `gh stack link` takes PR numbers, PR URLs, or branch names in stack order (bottom to top) and links them into a real stack, keeping their numbers, review history, and draft state. Branches without a PR get one created with the right base chaining; PRs already in a stack are left alone.

```bash
GH_REPO=<org>/<repo> scripts/gh-org run <org> -- gh stack link <bottom-pr> <top-pr>
```

Two gotchas, both learned the hard way:

- **A custom SSH host alias breaks repo detection.** With a remote like `git@work.github.com:org/repo.git`, `gh stack` fails with *"none of the git remotes ... point to a known GitHub host"*. There is no `--repo` flag; set `GH_REPO` instead, as above.
- **`--open` marks every PR in the stack ready for review**, drafts included. Omit it unless that is what you want.

`gh stack init <branch>...` likewise adopts existing branches rather than demanding new ones. So reach for `link` or `init` before ever proposing to rebuild a PR: the CLI's own `--help` is the authority here, and it documents more than the docs pages do.

## How the account is resolved

1. **Cached mapping:** `git config --global gh-org.account.<org>` (field first, org lowercased; git keys are case-insensitive, so `Widgetco` and `widgetco` are one entry).
2. **Probe:** otherwise each logged-in account is tested: does its login equal `<org>` (personal namespace), or is it an active member of `<org>`? First match wins and is **cached** into the git config above.
3. **Fail:** if no account has access, the script stops and says to run `gh auth login`.

Manage mappings directly when the probe guesses wrong:

```bash
scripts/gh-org list                       # show org -> account mappings
scripts/gh-org map <org> <account>        # pin one
scripts/gh-org unmap <org>                # forget it (re-probes next time)
scripts/gh-org account [<org>]            # print the account that would be used
```

The `gh-org.*` namespace holds the per-account git identity too: see [Git identity setup](#git-identity-setup-one-time).

## A pending invite looks like access

When an account should have org access but repo operations fail, check the **membership
state** rather than inferring it from a successful login. An unaccepted org invitation
authenticates fine and then denies every repo, which reads as a mysterious permissions bug:

```bash
scripts/gh-org run <org> -- gh api user/memberships/orgs/<org> --jq .state
```

- **`active`** access is real; the failure is something else.
- **`pending`** the invitation was never accepted. Accept it, then re-check.
- **the call fails** no logged-in account is a member. Add one (see below).

Once it reads `active`, pin the mapping so later work cannot pick a different account:

```bash
scripts/gh-org map <org> <account>
```

Note that **API access and SSH access are independent**. A healthy `gh` login says nothing
about whether pushes work; that is `setup-org-key`, and it needs running once per
org *and* once for your own login.

## Git identity setup (one time)

Per machine, once. Commits are attributed per repo, from the account that owns the org: never from a global identity, so a work repo can't be committed to with a personal address.

1. **Drop the global identity.** Git then refuses to invent one from `$USER@$HOSTNAME`:
   ```bash
   git config --global --unset user.name
   git config --global --unset user.email
   git config --global user.useConfigOnly true
   ```
   Existing repos relying on the global value now have no identity, and their next commit fails until one is set. That failure is the point.

2. **Cache the identity for each logged-in account** (`scripts/gh-org accounts` lists them):
   ```bash
   scripts/gh-org set-identity <account> "Full Name" you@example.com
   ```
   Stored as `gh-org.name.<account>` / `gh-org.email.<account>` in the global config. Git never reads these: they are a lookup table, not an identity.

3. **Verify:** `scripts/gh-org doctor` prints `GLOBAL IDENTITY:`, `USECONFIGONLY:`, and one `IDENTITY:` line per account.

Then, in each repo: right after cloning, and any time a commit fails with *"Author identity unknown"*:

```bash
scripts/gh-org apply          # origin -> org -> account -> repo's --local user.name/user.email
```

`scripts/gh-org identity [<org>]` prints what `apply` would write without touching the repo. The commit-time rules live in the `git-workflow` skill.

## When something fails

Run `scripts/gh-org doctor`: it reports `GH:`, `BREW:`, `ACCOUNTS:`, the org mappings, and the git-identity state. Act on it:

- **`GH: MISSING`:** install it and retry:
  ```bash
  brew install gh
  ```
- **`BREW: MISSING`:** Homebrew isn't set up. Read the `homebrew` skill, which installs it at the standard prefix, then `brew install gh`.
- **`ACCOUNTS: NONE`**, or the target org has no account: add one (see below).
- **Everything `OK`:** auth is not the problem; read the actual error.

## Adding an account

**Claude drives this; the user only approves in the browser.** Run the login in the **background** with stdin from `/dev/null` so `gh` uses the device-code flow instead of waiting on a TTY:

```bash
gh auth login --hostname github.com --git-protocol ssh --scopes read:org,admin:public_key </dev/null
```

Then grep the output for just the code and URL and relay them verbatim:

```bash
grep -E 'one-time code|Open this URL' <output-file>
```

`read:org` is required: the org-membership probe above depends on it. Monitor until `gh` exits, then re-run `scripts/gh-org doctor`.

Logging in a second account does **not** disturb the first; `gh` holds them all and `gh-org` selects between them per command.

## Never print tokens

Do not run `gh auth token`, `gh auth status --show-token`, or `--with-token` with a pasted PAT: those put a live credential in the transcript. `gh-org` reads the token internally and exports it only into the child process; it never prints it. See `secrets`.
