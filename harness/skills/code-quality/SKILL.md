---
name: code-quality
description: "The code-quality bar and the upstream review skills that enforce it: codebase-design, improve-codebase-architecture, code-review, grilling, and domain-modeling from mattpocock/skills. Read before reviewing a codebase or a change for quality, planning a refactor, or when one of those skills is missing."
---

# Code quality

The quality bar every change and review is held to, and the skills that check it. The
review skills come from `mattpocock/skills`; copies live beside this one in the coordinator
repo's `harness/skills` under their upstream names, with their origin in
`harness/skills/UPSTREAM.md`.

## The bar

1. **Testable.** Logic sits behind seams a test can reach without the network, the clock,
   or a terminal; anything that is hard to test is a design finding, not a testing one.
2. **One-way layers, one job each.** Dependencies point one way (entry points, then
   orchestration, then domain, then adapters); each layer has one responsibility, and no
   lower layer imports a higher one.
3. **Simple and readable.** The obvious code wins over the clever code; names say what a
   thing is in the domain's own words.
4. **Small functions.** A function does one thing at one level of abstraction; long ones
   split where a name for the piece appears.
5. **Comments say why, not what.** Comment the non-obvious reason, constraint, or
   workaround; never restate the code. Too few hides intent, too many buries it.

## The skills

| Skill | Use it to |
| --- | --- |
| `codebase-design` | Speak the deep-module vocabulary: seams, depth, interfaces worth their cost. Other skills lean on it. |
| `improve-codebase-architecture` | Scan a whole codebase for deepening opportunities and write a ranked HTML report. |
| `code-review` | Review changes since a commit, branch, or tag against the repo's own standards. |
| `grilling` | Walk a chosen design decision to the end; `improve-codebase-architecture` calls it. |
| `domain-modeling` | Keep a glossary and ADRs current; `improve-codebase-architecture` calls it. |

`code-review` also has a spec axis that needs `setup-matt-pocock-skills`, which writes
issue-tracker and label config into the repo. It is not installed here: run the standards
axis only, unless the repo's owner has chosen that setup.

## Install

The coordinator repo's Install Manifest installs these skills (`mise run install`), each as a
`symlink` item linking `~/.claude/skills/<name>` to `harness/skills/<name>`. Never install
them any other way, and never with `npx skills add`.

When one is not among this session's available skills, read it from
`harness/skills/<name>/SKILL.md` in the coordinator repo and tell the user to restart Claude
Code. If it is not there either, say so.
