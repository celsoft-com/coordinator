# Global Claude Code Instructions

These instructions apply across all projects.

## Identity

The user is Sean O'Dell, software engineer, working primarily in Python and TypeScript.

## Communication style

- **Where:** the rules live in `{{repo}}/harness/claude/STYLE.md` in the coordinator repo, re-injected by the
  `style-reminder.sh` hook at session start and every 10th prompt.
- **Not an `@STYLE.md` import:** that would inline the file here and put a second
  copy in context, which is the duplication the hook exists to avoid.

## Running commands

- **Know the tasks.** Run `mise tasks` at the start of a session in a mise project, and prefer a task (`mise run <task>`) over the equivalent raw command.
- **Never `mise exec`.** When a command needs the mise environment (tools, `.venv`, `PATH`, env vars), write a mise file task for it and run that.
- **Binary not found.** A missing mise environment is often why; that is a reason to write a task, not to reach for `mise exec`.

## Code style

- Write no comments unless the *why* is non-obvious.
- Don't add error handling for scenarios that can't happen.
- Don't introduce abstractions beyond what the task requires.

## UI components

- **Never write a brand-new UI component.** Every component comes from the app's design system (for Sean's apps, Service Dark's kit), used as it ships.
- **Missing one?** Ask Sean for a new component the design system implements, naming what it must do.
- **One falls short?** Ask Sean for the change to that component; never fork it or restyle it locally.

## Git

- **Commit as you go.** Commit each logical change as soon as it is finished, without asking; never push without the summary and approval the `git-workflow` skill describes.
- Follow the `git-workflow` skill before any git commit or push.
- Never skip hooks, never amend published commits, never force-push main.
- Stage specific files, not `git add -A` or `git add .`.

## Secrets

- Follow the secrets skill before touching any secret, credential, or .env file.

## Memory

- **Repo CLAUDE.md:** keep the local repo's `CLAUDE.md` updated as the source of truth for anything repo-specific or team-relevant. Update it proactively when something is learned that future sessions should know.
- **Global CLAUDE.md:** for personal preferences and cross-project behavior, update the global CLAUDE.md. It is `{{repo}}/harness/claude/CLAUDE.md` in the coordinator repo, installed to `~/.claude/CLAUDE.md` by `mise run install`; edit it there, never in `~/.claude` and never with chezmoi.
- **What goes where:** repo CLAUDE.md for project conventions, architecture, team decisions; global for personal style, identity, communication needs.

## Asking questions

- Bias toward acting without clarifying questions. Make a reasonable call and proceed; the user will redirect if needed.
- Only pause when the decision is genuinely the user's to make (destructive action, external visibility, ambiguous scope).
- **Use the AskUserQuestion tool for approval gates, not chat prose.** Any time the ask is "approve this exact thing (commit message, plan, choice) before I proceed," it must render as an actual prompt (AskUserQuestion), not a sentence ending in a question mark. This applies everywhere.
