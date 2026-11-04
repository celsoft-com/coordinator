---
name: skill-maintenance
description: "How to create and maintain agent skills, both project-local and shared: invoke when a workflow changes, a skill is missing or outdated, or something documented in a skill is found to be wrong."
verified: 2026-10-31
---

# Skill Maintenance

> Scope: this skill owns an individual `SKILL.md`: its format, frontmatter, and lifecycle.
> For the structure around it (collection layout, naming, bundled scripts, local
> development, and the Claude Code plugin/marketplace variant), read **`plugin-authoring`**.

Skills are the authoritative documentation for how Claude does work in a repo. Keep them current.

## When to act

- A workflow, command, or process changed → update the relevant skill
- A skill is wrong or misleading → fix it immediately, then continue
- No skill covers something Claude just did or learned → create one
- A tool, dependency, or task was added or removed → update the relevant skill

Never leave a known-wrong skill in place. Fix it in the same session it's discovered, and every fix ends with [After every change](#after-every-change).

## Where skills live

Two kinds, and the difference decides what you must do after editing:

- **Project-local:** `.claude/skills/<name>/SKILL.md` in the repo being worked on. Loads from the working copy.
- **Shared:** a skill in a collection or plugin repo of its own, installed into `~/.claude/skills`, a plugin, or wherever that collection says. It loads from where it was installed, not from the copy you edit.

Editing a shared skill changes nothing until the change reaches where it is installed. See [After every change](#after-every-change): that step is mandatory.

## Skill file format

Each skill is a **directory** containing a `SKILL.md`:

```
.claude/skills/<name>/SKILL.md
```

The directory name is the skill name. A flat `<name>.md` is not picked up: it must be `<name>/SKILL.md`.

```markdown
---
name: kebab-case-name
description: One-line summary: what it does and when to use it
verified: YYYY-MM-DD
---

# Skill Title

...content...
```

Set `verified:` to today's date whenever you create or update a skill.

### Frontmatter must be strict YAML

Claude Code parses frontmatter leniently. Every other agent uses a strict YAML parser and
**silently skips a skill it cannot parse:** no error, the skill simply never appears.

**Quote the description whenever it contains `: ` (colon-space), `#`, or starts with
`"`, `'`, `[`, or `{`.** A plain scalar like this is invalid and will be dropped:

```yaml
description: Owns every decision: the entry point, the approval flow    # BROKEN
description: "Owns every decision: the entry point, the approval flow"  # correct
```

Verify before committing: run the collection's own tests where it has them, and check every
`SKILL.md` strictly (frontmatter present, `name` equal to its directory, and no plain value a
strict YAML reader would reject).

### Optional frontmatter

- `disable-model-invocation: true`: keep the skill invocable via `/<name>` but prevent Claude from auto-loading it. Use for manual-only skills.
- `allowed-tools: Bash(...)`: grant specific tool permissions while this skill is active, scoped to the skill's lifetime only.

## Writing good skills

- Write direct instructions, not background or commentary
- Document the *why* only when it's non-obvious
- Cover edge cases and failure modes, not just the happy path
- A skill that needs a task describes *how to call it*: the task itself is the implementation

## After every change

Any edit to a shared skill (new skill, reworded description, one-word typo fix) is not live until it is released and installed. Do all three steps, every time, without being asked:

1. **Commit it.** Never end a skill edit with the work sitting uncommitted:
   - Stage the edited skill files: specific paths only, never `git add .`.
   - Follow the repo's `CLAUDE.md` and the `git-workflow` skill for the rest: conventional message, committed without asking.
   - Commit even a one-line fix, and even if the user didn't mention git.

2. **Install it.** Once the change is released the way its collection releases (merged to its default branch, a new plugin version), update the installed copy the way it was installed (`npx skills update`, `claude plugin update`, the collection's own install), never by hand-copying into `~/.claude/skills` or `~/.agents/skills`.

3. **Tell the user to restart Claude Code.** Say it explicitly as the last thing in the response, e.g. *"Restart Claude Code to load the change."* Do not restart it yourself, and do not claim the change is in effect before the restart: the running session still holds the old copy.

Order matters: commit as soon as the edits are written, install next, restart reminder last.

Project-local skills in `.claude/skills/` need no install (they load from the working copy at session start), but they still get a commit and a restart reminder.
