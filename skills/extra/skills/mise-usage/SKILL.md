---
name: mise-usage
description: "How to use mise in a project: running commands, managing tools, .env and .venv, Python/uv setup, writing tasks, and driving tasks from Claude."
verified: 2026-10-16
---

# Mise Usage

## Claude has no mise environment

When Claude runs a Bash command, it is **not** in an activated mise shell. Tools declared in `mise.toml` (`python`, `uv`, `node`, etc.) are not on PATH, `.venv` is not activated, and `.env` is not loaded.

**Never run raw tool commands** (`python`, `uv`, `pip`, `node`, or anything else managed by
mise), and **never run `mise exec`.** Every command goes through a mise task:

- **Know the tasks.** Run `mise tasks` at the start of a session, and use a task over the
  equivalent raw command whenever one exists.
- **No task fits.** Write a new file task for the command (see [Writing tasks](#writing-tasks))
  and run it with `mise run`. Tasks carry the full environment: tools, `.env`, `.venv`.

## mise.toml structure

`mise.toml` at the repo root declares tools and environment:

```toml
[tools]
python = "3.13"
uv = "latest"
node = "22"

[env]
_.file = ".env"                                              # autoload .env
_.python.venv = { path = ".venv", create = true }           # manage .venv
UV_PYTHON = { value = "{{ tools.python.path }}", tools = true }
```

`mise install` installs all declared tools. After that, `mise run` has the full environment.

**Pin every tool.** Give each one an explicit version or backend (`node = "22"`,
`ubi:owner/repo`, `npm:pkg`), so `mise install` provisions identical versions on every
machine. `latest` is acceptable only where drift genuinely does not matter.

**`[env]` holds non-secret values only.** mise exports `[env]` into every interactive
shell in the repo and every child process, so anything there is far more widely visible
than it looks: a token in `[env]` can shadow an unrelated tool's own credential. Keep
`[env]` to identifiers such as account ids, bucket names, and hostnames. Secrets are
Coordinator's: work that needs them runs only as a managed script the user approved, with the
values in that one process; they are never autoloaded and never declared here. See `secrets`.

## .env autoloading

Declare `_.file = ".env"` in the `[env]` block and mise loads it automatically for every `mise run` invocation. Never manually source `.env` before running commands. Gitignore `.env`; commit `.env.example` with placeholder values.

**Never autoload secrets.** Autoloading is safe for `.env` precisely because `.env` holds no secrets. Secrets are different: they reach only a managed script the user approved (`script` on Coordinator's bus), so the values exist only in that process and never reach an interactive shell. Never add a file of them to `_.file`.

## .venv management

Declare `_.python.venv = { path = ".venv", create = true, uv_create = true }` in the `[env]` block and mise creates and activates the `.venv` automatically, using `uv` to create it (much faster than the stdlib `venv`). Never run `python -m venv`, `uv venv`, or any manual venv command: mise owns this.

## Python and uv conventions

- Declare `python` and `uv` in `[tools]`; set `UV_PYTHON` so uv uses mise's Python, not system Python
- Declare dependencies in `pyproject.toml`: never `requirements.txt`
- Install/sync deps with `uv sync` inside a mise task
- Commit `uv.lock` for reproducible installs

## Writing tasks

All scripts run by humans or Claude are mise file tasks written in zsh. Never embed script logic in `mise.toml` or skills.

```zsh
#!/usr/bin/env zsh
#MISE description="What this task does"

# task logic here
```

Requirements: `#!/usr/bin/env zsh` on line 1, `#MISE description="..."` on line 2, file executable (`chmod +x`). Add `#MISE depends=["other:task"]` for prerequisites.

**File tasks only. Never an inline `[tasks]` table in `mise.toml`.** One location for every task keeps them discoverable and reviewable, and a task that starts inline never gets moved.

Arguments come after `--` and are read as `"$@"`: `mise run deploy -- --dry-run`. List everything with `mise tasks`.

**Warning:** Some formatters add a space after `#`, turning `#MISE` into `# MISE`, which breaks parsing. Use `# [MISE]` if that happens.

### Naming

A task's name is its path under the tasks directory. Subdirectories create `:`-namespaced names; `_default` makes a namespace directly runnable:

```
foo              # mise run foo
group/bar        # mise run group:bar
group/_default   # mise run group
```

### Shared helper library

A shared helper must be **non-executable** and named with a leading underscore. mise discovers *executable* files under `mise-tasks/` as tasks, so a `chmod +x` helper shows up as a phantom task that does nothing when run.

Source it at the top of every task: resolve it from the script's own path so it works regardless of where `mise run` is invoked:

```zsh
source "${0:A:h}/_lib.sh"   # ${0:A} = symlink-resolved absolute path; :h = dirname
```

A helper library should provide:

```zsh
header "..."             # bold heading
info "..."               # informational line
success "..."            # ✓ line
warn "..."               # ⚠ warning line
error "..."              # ✗ to stderr
dim "..."                # dimmed text (e.g. echoing a command before running it)
ask "prompt" "default"   # interactive text input → result in $REPLY
confirm "prompt"         # yes/no prompt → returns 0 for yes, 1 for no
```

It should also restore the working directory on source, so tasks act on the directory where `mise run` was invoked:

```zsh
[[ -n "${MISE_ORIGINAL_CWD}" ]] && cd "$MISE_ORIGINAL_CWD"
```

### Idempotency

Tasks must be safe to re-run. Check before mutating: don't assume state is clean.

## Troubleshooting mise activation

If `mise run` fails because `mise` is not found, the shell is not activated. Check:

```bash
command -v mise          # should print a path
echo $MISE_SHELL         # should print "zsh", "bash", etc.; empty means not activated
```

**Do not activate it yourself.** Tell the user mise is not activated in their shell, and
point them at mise's own activation docs (https://mise.jdx.dev/getting-started.html). Their
shell startup files are theirs: a line you append may duplicate one their dotfiles already
manage.

After it is activated, open a new terminal; the current session will not pick it up.
Once activated, `mise install` installs the tools declared in `mise.toml` for the current
project.

## Driving tasks from Claude

When a skill drives a mise task that would otherwise trigger a Bash permission prompt, collapse the two prompts into one with `allowed-tools` in the skill's frontmatter:

```yaml
allowed-tools: Bash(mise run my:task:*)
```

The grant is active only while the skill runs and lapses when it finishes. The `AskUserQuestion` in the skill becomes the single decision point (for an agent Coordinator started, a question in your Runbook: `step`, a Wait with `for: "answer"`). Never blanket-allow mise in `settings.json` (`Bash(mise run:*)`): that silences prompts for tasks that have no approval gate.
