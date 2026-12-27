---
name: secrets
description: MUST READ before touching any secret, credential, .env file, or API key. Covers where secrets live (Coordinator's hub keeps them, and no agent is ever given a value), the only way work uses them (a managed script the user reviewed and approved, run with `script`), proposing one, the rules that keep a value out of git and out of the transcript, adding a secret your work needs, and what to do when one is exposed.
---

# Secrets

Secrets are kept by Coordinator's hub, one list for every repo, never in a repo, your worktree or
your machine. The user gives each value once, in Coordinator (Secrets, in the panel's header). You
never see a value and never choose who does: a value
is used only inside Coordinator's own commands, and by a managed script whose exact content the
user reviewed and approved.

## Hard rules

1. **Never ask the user for a value, and never try to read one.** Not from them, not from a file,
   not from a process. A name with no value is added with `secret` on the bus, which tells them.
2. **Never run a command whose output is a secret.** No `env`, `printenv`, `echo $API_KEY`, or a
   script that prints one, not in error messages, not into a log file.
3. **Never pass a secret as a command-line argument.** It lands in shell history and process
   lists. A script reads it from its environment.
4. **Never commit a secret.** Only names (`secrets.tmpl`) go in git.

## Which secrets there are

`secrets` on the bus lists every name and whether it's filled; one that `differs` has several values
from before there was one list, and no script gets it until the user picks one. A repo may commit a
`secrets.tmpl` naming the secrets it needs (names only, values never); a name it declares that the
hub has no value for shows as missing.

```
# What this repo needs.
GITHUB_TOKEN=
STRIPE_KEY=
```

## A secret your work needs

Send `secret` on the bus with its name. It is added to the list, and the user is told to give it
a value only when it has none. Then carry on with what doesn't need it; you are told, by name, once
the user gives it a value, so never poll or ask for the value.

## Running work that needs them: managed scripts

Work that needs a secret runs only as a **managed script**: a named, self-contained script the
user read and approved, exactly as it is. Every repo's approved scripts are one pool any slot may
run; the user approves the code, and it gets the secrets it names and no other.

- **Run one:** `script` on the bus, with its `name` (`repo/name`, or a bare name for your own
  repo's) and optional `args` (a list of words). The hub runs the exact content the user approved
  (never a file of a checkout or your worktree) in a private folder of its own on your machine,
  with the secrets **its content names** in that one process's environment, and answers its exit
  status and output with each value replaced by its name (`[API_KEY]`).
- **Just run the script you need.** Never hold back because it isn't approved, and never ask the
  user yourself: `script` on one that waits for their review (only proposed, or a file of your
  worktree named with `path`, which the hub reads and proposes as you run it, a change to an
  approved one included) answers `asked` and waits for the user as a task in your Runbook, beside
  the one you're on, holding up nothing. Once they decide, its result, or their decline, is that
  task's, and you're told. It's the only way to ask. Take back an ask you no longer need with
  `step` and change `{ skip: its address, why }`.
- **Name every secret it needs in the script:** one it only passes on to a program it runs (such as
  `wrangler` reading `CLOUDFLARE_API_TOKEN`) isn't given unless the script's text holds its name.
- **A secret with no value** that the script uses is simply absent, so the script fails on its own;
  the answer names those in `missing`.
  Add each with `secret`, and the user gives its value. Never ask for a value.
- **Find one before writing one:** `scripts` lists your repo's scripts and those on its visible
  list, each with what it does, its arguments and the secret names it uses; `scripts` with `find`
  searches every repo's by name, description and secret names. A script another repo has runs for
  you too, so search before proposing.
- **Keep the visible list minimal:** `script_list` with a `repo/name` puts another repo's script
  on your repo's visible list (no approval), and with `remove` takes it off. Put scripts used often
  there; find rare ones with `find`.
- **Propose one:** write it in your worktree as **one self-contained file**: a shell script, a Node
  script importing only Node's own modules (`node:...`), or a Python script declaring its packages
  inline with uv's `# /// script` header (run with `uv run --script`). Then send `script_propose`
  with its `name`, `path`, a one-line `description` (how others find it) and, when it takes any,
  `args` (its usage). Anything else is refused, and so is content the user already approved as
  another script, naming that one. Its exact content waits for the user's review as a task in your
  Runbook; once approved, any slot runs it, before it lands or after. To run one yourself, just
  send `script`: it proposes by itself. A proposal is kept only while a task waits on it.
- **Any change waits again.** A change to its file is a new proposal (`script_propose`, or `script`
  with its `path`); `script` without `path` runs what they approved until they approve the change. Keep a managed script small, read its secrets from its
  environment, and print only what you need to see.

- **The user may be asked each time.** Two switches on a script, theirs alone to set (`scripts` says
  which are on, `asks_user`):
  - *Before it runs:* each run waits for their click as a task in your Runbook, and covers only that
    run with those arguments. `script` answers `asked`; the result, or their decline, is that task's.
  - *Before you see its output:* it runs at once, and you're told only whether it succeeded. If they
    share the output it becomes the task's result; if they keep it private you never get it. Never
    run it again, or another script, to see what they kept.
- **Propose removing one of your repo's:** `script_remove` with its `name` and a `reason`. The user
  sees what still uses it, and only they remove it. Another repo's script is its own slots' to
  propose.

## Naming a secret a script needs

Name it so every repo's scripts can share it, in this order of preference:

1. The tool's own standard environment variable: `AWS_ACCESS_KEY_ID`, `CLOUDFLARE_API_TOKEN`,
   `TF_VAR_<name>`, `GITHUB_TOKEN`.
2. The name `secrets` already lists for the same thing.
3. Only then a new name, in that style. A repo needing a value of its own needs a name of its own.

Landing scripts (Before, During and After landing) get the secrets they name, only while the
user has approved their content as a managed script of that repo at the same path.

## If a secret is exposed

A secret committed to git, printed in logs, or passed as an argument is compromised:

1. **Rotate it at the source immediately.** Revoke and regenerate it at the service that issued
   it. Removing the commit is not enough: it is in history and may already be cached.
2. **Audit access logs** if the service offers them.
3. **Tell the user**, who sets the new value in Coordinator.

Never quietly delete the exposed value and move on without rotating.
