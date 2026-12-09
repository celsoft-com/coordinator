---
name: secrets
description: MUST READ before touching any secret, credential, .env file, or API key. Covers where a repo's secrets live (Coordinator's hub keeps them, and no agent is ever given a value), the only way work uses them (a managed script the user reviewed and approved, run with `script`), proposing one, the rules that keep a value out of git and out of the transcript, adding a secret your work needs, and what to do when one is exposed.
---

# Secrets

A repo's secrets are kept by Coordinator's hub, one set per repo, never in the repo, your
worktree or your machine. The user gives each value once, in Coordinator (the repo's Configure,
or any of its slots' Slot view, Secrets). You never see a value and never choose who does: a value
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

## Running work that needs them: managed scripts

Work that needs a secret runs only as one of the repo's **managed scripts**: a named script in the
repo that the user read and approved, exactly as it is.

- **Run one:** `script` on the bus, with its `name` and optional `args` (a list of words). The hub
  runs it from the repo's default branch as the main checkout on your machine has it (never your
  worktree), with the repo's secrets in that one process's environment, and answers its exit
  status and output with each value replaced by its name (`[API_KEY]`).
- **Propose one:** write the script in your worktree (a `.mjs` or `.js` runs with Node, anything
  else as a program), then send `script_propose` with its `name` and `path`. Its exact content
  goes to the user for review; it runs with the secrets only once they approve it and it has
  landed on the default branch.
- **Any change waits again.** A script whose file differs from what the user approved doesn't run;
  its new content waits for their review. Keep a managed script small and self-contained, read its
  secrets from its environment, and print only what you need to see.

Landing scripts (Before, During and After landing) get the secrets the same way: only while the
user has approved their content as a managed script at the same path.

## If a secret is exposed

A secret committed to git, printed in logs, or passed as an argument is compromised:

1. **Rotate it at the source immediately.** Revoke and regenerate it at the service that issued
   it. Removing the commit is not enough: it is in history and may already be cached.
2. **Audit access logs** if the service offers them.
3. **Tell the user**, who sets the new value in Coordinator.

Never quietly delete the exposed value and move on without rotating.
