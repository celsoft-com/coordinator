---
name: bus-work
description: "MUST READ before any git push or gh command, as an agent the coordinator bus started: your work reaches GitHub only through the bus, so which gh reads you may run, why git push is denied, and what you send the bus instead (push, land, github, pr)."
---

# Working through the bus

You are an agent the coordinator bus started. Your work reaches GitHub only through the bus; these
rules hold whatever other skills you have, and win where one of them says otherwise.

## Git

- **Never push.** Your brief says so, and your permissions deny `git push`.
- **Back up or share a branch:** send the bus's `push`, which puts your branch on GitHub under its
  own name and lands nothing.
- **Land finished work:** send `land`. It checks the branch and lands it the repo's way.
- **Behind:** when `land` says the branch is behind, rebase it onto the origin default branch,
  resolve the conflicts, test, and send `land` again; that rebase needs no ask.
- **Before landing:** where the repo has a Before landing command, `land` runs it before it pushes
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
