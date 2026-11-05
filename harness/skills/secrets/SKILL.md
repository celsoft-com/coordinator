---
name: secrets
description: MUST READ before touching any secret, credential, .env file, or API key. Covers the .env / .env.secrets / secrets.tmpl convention, the rules that keep a value out of git and out of the transcript, how to use a secret inside a script, checking a repo's secrets are filled in, and what to do when one is exposed. Knows nothing about any particular secret manager.
---

# Secrets

Secrets live in files, and this skill owns those files. It is deliberately independent of
any secret manager: everything here works the same whether values were typed in by hand or
pulled from a vault. If you do use 1Password, the `1password` skill can fill the file for you,
but nothing in this skill requires it.

## Hard rules

1. **Never read a `.env*` file.** Not with `cat`, `Read`, `Bash`, or any tool. It may hold
   live credentials, and reading it pulls them into context where they can be logged or
   cached. This holds even if you expect the file to contain only placeholders.

2. **Never let a secret value reach the transcript.** Stricter than "do not print it", and
   the rule that actually matters for an agent: anything a tool returns becomes part of the
   conversation. So never run a command whose *output* is a secret. A secret is only ever
   touched **inside a script** that consumes it without emitting it, and Claude runs that
   script.

3. **Never commit a secret file.** `.env` and `.env.secrets` are gitignored. Only the
   manifest is committed, and it holds no values.

4. **Never pass a secret as a command-line argument.** It lands in shell history and in
   process lists. Read it from the environment inside a script.

5. **Never print or log a secret value.** No `echo $API_KEY`, not in error messages, not
   into a log file.

## The three files

| File | Committed | Readable | Holds |
| --- | --- | --- | --- |
| `.env` | no | **no** | non-secret configuration |
| `.env.secrets` | no | **no** | secret values |
| `secrets.tmpl` | **yes** | yes | names, and where each value comes from |

`.env.example` stays the committed companion to `.env`, documenting non-secret config with
placeholder values.

**`secrets.tmpl` is the one file here that is safe to read**, and it deliberately does not
start with `.env` so it never trips rule 1. It is a declaration, not a copy-me template for
a human: each line names an environment variable and says where its value lives.

```
# What this repo needs.
GITHUB_TOKEN={{ op://Employee/gh-token/password }}
STRIPE_KEY={{ op://Employee/stripe-live/password }}
```

**The reference syntax belongs to whatever resolves it**, not to this skill. The example
above is 1Password's, where `{{ op://vault/item/field }}` is what `op inject` substitutes
and a bare `op://...` is copied through untouched, producing a file full of reference text
and no error. See the `1password` skill for the exact rules.

Naming a **per-user** vault such as `Employee` is what lets one committed manifest serve
the whole team: every person resolves their own values from the same file, because the
resolver authenticates as them.

Because it is per-repo and committed, a checkout tells you exactly which secrets it needs
without anyone having to ask, and adding a secret is a reviewable diff.

## Filling `.env.secrets`

Two paths, same result. The manifest is the contract; how it gets resolved is not this
skill's concern.

- **By hand.** Copy the names out of `secrets.tmpl` and fill in real values. The references
  act as pointers telling you where to look.
- **With a resolver.** If the repo's references point at a secret manager you use, a single
  command can materialize the file. For 1Password that is the `1password` skill.

Either way `.env.secrets` must be gitignored **before** it is filled in. That is the one
mistake here that cannot be undone by editing a file.

## Adding a secret as a coordinator agent

An agent the coordinator bus started never touches `.env.secrets` itself: its own tools are denied every `.env*` file.
When its work needs a new secret:

1. **Declare it** in `secrets.tmpl`, in the same change as the code that uses it.
2. **Add its name** with the bus's `secret_key` Message Type (`name`, and `repo` when it is not your own). The bus
   appends an empty `NAME=` line when no line names it yet, and tells Sean so he fills it in from the repo's Settings.
   The reply is `added` or `already there`, never anything about a value.
3. **Stop there.** An agent never sets, overwrites, or reads a value; Sean does, on the Web Page.

## Using secrets

`.env.secrets` is **sourced inside the task that needs it**, so the values exist only in
that process:

```bash
#!/usr/bin/env zsh
set -euo pipefail
source .env.secrets
curl -H "Authorization: Bearer $GITHUB_TOKEN" ...
```

**Never autoload it.** Do not add it to mise's `_.file`, and do not put its values in
`[env]`: both export into every interactive shell and every child process in the repo,
which is precisely the exposure this file exists to avoid. Autoloading plain `.env` is fine
because `.env` holds no secrets. See the `mise-usage` skill.

**Never build a one-liner that extracts a value**, such as
`KEY=$(grep KEY .env.secrets | cut -d= -f2) some-command`. That both reads the file and
risks the value showing up in process state.

## Checking a repo's secrets are filled in

Run this skill's `scripts/secrets-check` from the repo root. It compares the names declared
in `secrets.tmpl` against what is actually in `.env.secrets` and reports one line per name,
**never a value**:

```
GITHUB_TOKEN: PRESENT
STRIPE_KEY: EMPTY
OLD_TOKEN: EXTRA
```

- **`PRESENT`** the name has a non-empty value.
- **`MISSING`** declared but absent. Fill it in.
- **`EMPTY`** the name is there with no value. Same fix, different cause.
- **`EXTRA`** present locally but no longer declared. A stale leftover, not a failure.

Exit is 0 only when every declared name is `PRESENT`. It also warns when `.env.secrets` is
not gitignored, and prints `NO_MANIFEST` for a repo that declares no secrets.

Use this rather than inspecting the file yourself. It reads `.env.secrets` so that you do
not have to, which is the whole point.

## If a secret is exposed

A secret committed to git, printed in logs, or passed as an argument is compromised:

1. **Rotate it at the source immediately.** Revoke and regenerate it at the service that
   issued it. Removing the commit is not enough: it is in history and may already be cached
   by the forge, CI, or a mirror.
2. **Audit access logs** if the service offers them.
3. **Update `.env.secrets`** with the new value, and the manifest if the location changed.

Never quietly delete the exposed value and move on without rotating.
