---
name: secrets
description: MUST READ before touching any secret, credential, .env file, or API key. Covers where a repo's secrets live (Coordinator's hub keeps them, and every slot of the repo on any machine has them), running a script or Python with them through coord-secrets, the rules that keep a value out of git and out of the transcript, adding a secret your work needs, and what to do when one is exposed.
---

# Secrets

A repo's secrets are kept by Coordinator's hub, one set per repo, never in the repo or your
worktree. The user gives each value once, in Coordinator (the repo's Configure, or any of its
slots' Slot view, Secrets), and the hub hands them to every machine running a slot of the repo,
yours and your followers' included. You never see a value: your scripts run with them.

## Hard rules

1. **Never read a value.** Not the env file holding them, not with `cat`, `Read`, `Bash`, or any
   tool. Anything a tool returns becomes part of the conversation.
2. **Never run a command whose output is a secret.** No `env`, `printenv`, `echo $API_KEY`, or a
   script that prints one, not in error messages, not into a log file.
3. **Never pass a secret as a command-line argument.** It lands in shell history and process
   lists. A script reads it from its environment.
4. **Never commit a secret.** Only names (`secrets.tmpl`) go in git.
5. **Never ask the user for a value.** One they gave is already yours through `coord-secrets`;
   a name with no value is added with `secret` on the bus, which tells them.

## Using them: `coord-secrets`

`coord-secrets run <command> [args...]` runs the command with the secrets of the repo the current
folder is in added to its environment. It is on your PATH; it prints nothing of them.

```bash
coord-secrets run ./scripts/deploy.sh
coord-secrets run python3 scripts/sync.py      # os.environ["API_KEY"] inside
coord-secrets run mise run publish
```

In a mise task, put it in the task's `run`, so the values exist only in that process:

```toml
[tasks.deploy]
run = "coord-secrets run ./scripts/deploy.sh"
```

- `coord-secrets names`: each name and whether it has a value (`filled` or `empty`), never a value.
- `coord-secrets file`: the path of the env file (`NAME='value'` lines), for a tool that loads an
  env file itself, such as python-dotenv's `load_dotenv(path)` inside a script. Never read it
  yourself.

**Never autoload them.** Not in mise's `_.file` or `[env]`, not sourced into your shell: both
export into every process that follows. Autoloading a plain `.env` of non-secret configuration is
fine. See the `mise-usage` skill.

## Which secrets a repo has

`secrets` on the bus lists your repo's names and whether each is filled. A repo may commit a
`secrets.tmpl` naming the secrets it needs (names only, values never); a name it declares that the
hub has no value for shows as missing.

```
# What this repo needs.
GITHUB_TOKEN=
STRIPE_KEY=
```

## A secret your work needs

Send `secret` on the bus with its name. It is added to your repo's secrets, and the user is told
to give it a value only when it has none. Then carry on with what doesn't need it, or wait for
the user's word; never ask for the value.

## If a secret is exposed

A secret committed to git, printed in logs, or passed as an argument is compromised:

1. **Rotate it at the source immediately.** Revoke and regenerate it at the service that issued
   it. Removing the commit is not enough: it is in history and may already be cached.
2. **Audit access logs** if the service offers them.
3. **Tell the user**, who sets the new value in Coordinator.

Never quietly delete the exposed value and move on without rotating.
