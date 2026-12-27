---
name: github
verified: 2026-12-27
description: "MUST READ before running any `gh` command, before reading code in another repo, and before any GitHub work (PRs, issues, runs, clones). An agent Coordinator started reads other repos from the machine's checkouts or a read-only clone and does GitHub work through its bus tool, never gh's writes or `gh api`. Otherwise: several GitHub accounts are logged in at once, and this routes each `gh` command to the account that has access to the target org; also stacked pull requests, verifying GitHub features against the live API, installing `gh`, and adding an account."
---

# GitHub CLI (`gh`), org-aware

## Agents Coordinator started

If you have Coordinator's bus tool (`send`), this section is how you work with GitHub, ahead of everything else in this skill and of any other skill that sends you to `gh`.

### Reading code in another repo

Never `gh` (`gh api` and `gh repo clone` are refused you, and gh's reads don't give you a checkout). Read it from git, in this order:

1. **The machine's checkout:** each repo on the hub's list is cloned at `<development>/repos/<org>/<repo>` (`send` type `hub` gives `development`, such as `~/Development`; the first line of `git worktree list` in your own worktree is your repo's checkout there). Other slots' worktrees are at `~/.herdr/worktrees/<repo>/<group>`. Never change another checkout: no checkout, pull, reset or commit there. Fetch, then read the default branch as origin has it:
   ```bash
   git -C ~/Development/repos/<org>/<repo> fetch -q origin
   git -C ~/Development/repos/<org>/<repo> show origin/main:path/to/file
   git -C ~/Development/repos/<org>/<repo> grep -n <pattern> origin/main
   ```
2. **Not on this machine:** a shallow, read-only clone of your own, in your scratchpad directory (else `mktemp -d`), never under `<development>/repos` (that layout is the hub's):
   ```bash
   git clone -q --depth 1 https://github.com/<org>/<repo>.git <scratchpad>/clones/<repo>
   ```
   git signs in through Coordinator (its credential helper picks the org's account), so a private repo clones too. Read it, commit nothing there, and delete it when done.
3. **The clone is refused:** no account the hub has reaches that org. `message` the user, naming the repo; don't try gh.

To change another repo rather than read it, that's its own slot: as lead, ask with `follower`, or `open` an issue for it.

### GitHub work goes through the bus

| You want | Through Coordinator |
|---|---|
| Push your branch | `push` |
| Land your work (push or its PR, as the repo says) | your Runbook's land Runbook (`step` with change { use: "land" } when it has none) |
| A PR that's a step of the work, such as a preview | `pr` |
| What landed in a repo before | `changes` |
| Which account acts for each org | `github` |
| An issue for work that isn't yours now | `open` (the hub's issues, not GitHub's) |
| A secret your work needs | `secret` |

git push, gh's writes (create, edit, comment, merge, close, rerun...), `gh api`, `gh auth`, `gh extension`, `gh secret` and `gh release` are refused you. gh's reads are yours: `gh pr view`, `gh pr checks`, `gh run list`, `gh run view --log-failed`, `gh issue view`. Give their flags last (`gh pr view 5 -R org/repo`): flags before the subcommand are refused, whatever follows. Accounts, sign-ins, scopes and git identity are the hub's (the user's Settings, GitHub): when one fails, `message` the user; never run `gh auth login` or this skill's `gh-org` setup.

### Other skills that send you to gh

Some installed skills assume `gh`; under Coordinator, this section wins over them:

- **gh-stack** (`github/gh-stack`): `gh stack push` and `submit` push and open PRs outside the bus. Don't build stacks; land through your Runbook, or `message` the user if the work needs one.
- **setup-matt-pocock-skills, triage, to-tickets** (`mattpocock/skills`): their GitHub issue tracker is `gh issue create/edit/comment/close`. Use the hub's issues (`open`, `comment`, `edit`, `close`) instead.
- **wizard** (`mattpocock/skills`): its `set_secret` runs `gh secret set`. Add the name with `secret`; the user fills it.
- **A skill that starts work from a GitHub issue**: reading it with `gh issue view` is allowed; its clone step yields to *Reading code in another repo* above.

## Everywhere else

Without Coordinator's bus, the rest of this skill applies.

The machine has **more than one GitHub account logged into `gh`** (a personal one, one per company org). Only one is "active", and it is whichever was switched to last: so a bare `gh pr create` regularly runs as the wrong identity and fails with a confusing *"Could not resolve to a Repository"*.

The fix is per-command, not global: this skill's `scripts/gh-org` picks the account for the **target org** and injects that account's token as `GH_TOKEN` for one invocation. Nothing global is switched, so parallel sessions on different orgs don't fight.

This wires the **API** side (`gh`). The **git** side (push, clone) signs in separately: on a Coordinator machine over HTTPS, through Coordinator's credential helper, as the org's account; elsewhere however the machine is set up, such as an SSH key GitHub accepts for the org. Having one side set up says nothing about the other. `git-workflow` owns commit rules, per-repo identity, and the on-disk repo/worktree layout.

## The rule

Anything that touches a repo, PR, issue, run, or org goes through:

```bash
<skill>/scripts/gh-org run [<org>] -- gh <args>...
```

Omit `<org>` inside a git repo: it is parsed from the `origin` remote. Pass it explicitly when outside a repo or when targeting another org.

Bare `gh` is fine only for account-agnostic commands: `gh --version`, `gh auth status`, `gh auth login`.

**Never `gh repo clone`.** It writes into the current directory and ignores the on-disk layout. Cloning belongs to the `git-workflow` skill: read its **Repo layout** section and run its `clone` task, which places the repo correctly and clones over HTTPS, as Coordinator signs git in.

Examples:

```bash
scripts/gh-org run -- gh pr create --fill                       # org from the remote
scripts/gh-org run -- gh pr list --state open
scripts/gh-org run -- gh pr checks
scripts/gh-org run acme -- gh issue view 42 --repo acme/api --json title,body
scripts/gh-org run octo-user -- gh repo list --limit 20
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

1. **The repo's own login:** inside a repo whose config sets `github.user` (Coordinator writes it, with the repo's name and email, into every repo it keeps), that login acts for the repo's own org, ahead of everything below.
2. **Cached mapping:** `git config --global gh-org.account.<org>` (field first, org lowercased; git keys are case-insensitive, so `Acme` and `acme` are one entry).
3. **Probe:** otherwise each logged-in account is tested: does its login equal `<org>` (personal namespace), or is it an active member of `<org>`? First match wins and is **cached** into the git config above.
4. **Fail:** if no account has access, the script stops and says to run `gh auth login`.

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

Note that **API access and git access are independent**. A healthy `gh` login says nothing
about whether pushes work. On a Coordinator machine git signs in over HTTPS as the org's account
in Coordinator's Settings, GitHub, so that account needs access to the repo. Elsewhere, with
per-org SSH keys, pushes need a key GitHub accepts for each org you push to.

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
- **`BREW: MISSING`:** Homebrew isn't set up. Install it from https://brew.sh at its standard prefix, then `brew install gh`.
- **`ACCOUNTS: NONE`**, or the target org has no account: add one (see below).
- **Everything `OK`:** auth is not the problem; read the actual error.

## Adding an account

**On a Coordinator machine**, accounts are added in Coordinator's Settings, GitHub, by the user: Coordinator gives them to every machine and signs git in with them over HTTPS. Tell the user, and don't run what follows.

**Elsewhere, Claude drives this; the user only approves in the browser.** Run the login in the **background** with stdin from `/dev/null` so `gh` uses the device-code flow instead of waiting on a TTY:

```bash
gh auth login --hostname github.com --git-protocol ssh --scopes read:org,admin:public_key </dev/null
```

Then grep the output for just the code and URL and relay them verbatim:

```bash
grep -E 'one-time code|Open this URL' <output-file>
```

That line is for a machine whose git signs in with SSH keys (`admin:public_key` lets `gh` upload one). Where git uses HTTPS, pass `--git-protocol https` and leave `admin:public_key` out.

`read:org` is required: the org-membership probe above depends on it. Monitor until `gh` exits, then re-run `scripts/gh-org doctor`.

Logging in a second account does **not** disturb the first; `gh` holds them all and `gh-org` selects between them per command.

## Never print tokens

Do not run `gh auth token`, `gh auth status --show-token`, or `--with-token` with a pasted PAT: those put a live credential in the transcript. `gh-org` reads the token internally and exports it only into the child process; it never prints it. See `secrets`.
