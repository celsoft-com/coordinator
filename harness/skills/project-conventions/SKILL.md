---
name: project-conventions
verified: 2026-10-16
description: "MUST READ whenever a new project or repo is created or scaffolded, and whenever the user asks for a project to follow good code conventions. Ensures the project has a CLAUDE.md and that it carries the standard conventions section, creating the file if missing and merging into it if present."
---

# Project Conventions

This skill makes sure a project's `CLAUDE.md` exists and carries the standard
[conventions](#the-conventions), so every later session in that project follows them.

## When to apply

- **New project.** Right after creating or scaffolding a repo or project directory, before
  the first commit.
- **On request.** The user asks for a project to follow good conventions, best practices,
  or "our conventions".

Do it without asking: the user wants the file in place, not a discussion of it.

## Apply it

1. **Find the project root.** The git toplevel if there is one, else the directory just
   created.
2. **No `CLAUDE.md`.** Create it with a `# CLAUDE.md` heading, one line saying what the
   project is (from the conversation, or the directory name if there is nothing else), then
   the conventions section below verbatim.
3. **`CLAUDE.md` exists.** Read it first. Then:
   - No `## Code conventions` section: append the section below.
   - Section present: add only the bullets it is missing. Never reword, reorder, or delete
     what is already there, since the repo may have deliberately diverged.
   - A rule in the file contradicts one below: keep the file's rule and tell the user about
     the conflict in one line.
4. **Commit.** Follow the `git-workflow` skill. In a new project, fold `CLAUDE.md`
   into the first commit rather than a separate one.

Re-running this skill on a project that already has every convention changes nothing.

## Required skills

The conventions depend on the `codebase-design` skill from `mattpocock/skills`. If it is not
among this session's available skills, install it as the `code-quality` skill
describes, which installs it with the other review skills.

A newly installed skill does not load until the agent restarts, so for the rest of this
session read it directly from `~/.agents/skills/codebase-design/SKILL.md`, and tell the user
to restart to load it. If the install fails, stop and report the error; do not write the
conventions without the skill they point to.

## The conventions

Copy this section into the project's `CLAUDE.md`:

```markdown
## Code conventions

- **Design:** design and change code following the `codebase-design` skill. If it is not
  available, install it with `npx -y skills add mattpocock/skills --skill codebase-design -g -y`.
- **Commits:** commit each finished change as you go, without asking; push only after
  showing every unpushed commit and getting approval, per the `git-workflow` skill.
- **Tools:** pin every tool version in this project's `mise.toml` and run tools through
  mise, following the `mise-usage` skill. Install nothing globally (`brew`,
  `npm -g`, `pip --user`, `uv tool`, `go install`) unless mise cannot provide the tool, and
  then say why.
- **Tasks:** write automation as mise file tasks under `mise-tasks/`, never as tasks in
  `mise.toml` and never as standalone shell scripts unless a mise task cannot do the job.
  Group related tasks into folders, so `mise-tasks/db/migrate` runs as `mise run db:migrate`.
- **Running things:** at the start of a session run `mise tasks` to learn every task, and
  use a task over the equivalent raw command whenever one exists. Never run `mise exec`;
  when a command needs the mise environment
  (tools, env vars, `.env`), write a mise task for it and run that.
```

The `Commits` line is the opt-in the `git-workflow` skill looks for. Keep its
wording exact.
