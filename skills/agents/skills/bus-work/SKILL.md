---
name: bus-work
description: "MUST READ before any git push or gh command, before adding a secret, or before writing a Profile's Action or Event Handler, as an agent the coordinator bus started: your work reaches GitHub only through the bus, so which gh reads you may run, why git push is denied, and what you send the bus instead (push, land, github, pr); where a secret goes, your repo's .env.secrets or your slot's; and how to write a Profile's Actions and Event Handlers."
---

# Working through the bus

You are an agent the coordinator bus started. Your work reaches GitHub only through the bus; these
rules hold whatever other skills you have, and win where one of them says otherwise.

## Git

- **Never push.** Your brief says so, and your permissions deny `git push`.
- **Back up or share a branch:** send the bus's `push`, which puts your branch on GitHub under its
  own name and lands nothing.
- **Land finished work:** send `land`. It checks the branch and lands it the repo's way.
- **Change Summary:** every `land` with code carries `summary` (one plain sentence), `built` (what
  was built, a few plain lines), and `challenges` (what was hard: dead ends, surprises; empty when
  nothing was). The repo's history keeps the one from the land that reached the default branch, and
  the user reads it there, so write it for them, not for a reviewer. Leave out `body` and the PR's
  description is made from them.
- **Behind:** when `land` says the branch is behind, rebase it onto the origin default branch,
  resolve the conflicts, test, and send `land` again; that rebase needs no ask. If the rebase
  changed how something works, say so in `challenges` (and `built`) on that land.
- **Before landing:** where the repo has a Before landing script, `land` runs it before it pushes
  and says so, so leave that testing to `land`.

## GitHub

- **Reads only:** `gh run view` (`--log-failed` for a failed check's log), `run list`, `run watch`,
  `pr view`, `pr checks`, `pr diff`, `pr list`, `issue view`, `issue list`, `workflow view`,
  `workflow list`, and `repo view`.
- **Another org's account:** where the `github` skill's `gh-org` is installed, run the same reads
  as `gh-org run [<org>] -- gh ...`.
- **Every write, and `gh api`, is denied.** The bus does that work: `land` opens or updates your
  PR, `github` reads its state, checks, and comments, and the bus messages you its reviews, failed
  checks, and merge.
- **A PR your work needs open** (a preview environment, a bootstrap): send `pr`, and close it with
  `pr_close` when it has done its job.

## Secrets

- **Your slot has its own `.env.secrets`:** when your agent starts, the bus copies the repo's file
  (in its main checkout) into your worktree, if your worktree has none and git ignores it there.
  Run commands from your worktree; they read it as written.
- **The two are apart after that:** a value the user changes in the repo's Settings does not reach
  your slot, and one changed on your slot's Secrets does not reach the repo.
- **Your slot's file is temporary:** it goes when the track is cleaned up.
- **A secret the repo needs from now on:** send `secret_key` (name). It goes in the repo's file,
  and the user fills it in from the repo's Settings. Your slot's copy was made earlier, so ask the
  user to fill it in on your slot's Secrets too when you need it now.
- **A secret only this track's work needs:** send `secret_key` (name, slot: true). It goes in your
  slot's file only, and the user fills it in from your slot's Secrets.
- **You decide which:** a secret that will outlast this track goes in the repo; one your work needs
  only for now goes in the slot.

## Profiles

- **Writing an Action or Event Handler:** a Profile's files in `.coord_repo/profiles/<name>/`
  (`actions/<name>.md`, `handlers/<name>.md`) are what agents are told, so write them as prompts.
- **An Action's task** is the agent's first prompt, read beside its brief: the goal, numbered
  steps with the commands that matter, then what done looks like. A page at most; know-how used
  again belongs in a skill the Profile chooses, which loads only when needed.
- **A Handler** is said at every firing of its Event, and a Reminder every few turns, so keep
  each to a few lines.
- **No length is enforced:** Claude has room for far more, but long text dilutes what matters.
