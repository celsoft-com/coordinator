---
name: 1password
description: "Set up the 1Password CLI (op) so a repo's secrets resolve into .env.secrets, authenticating as the user with no desktop app and no administrator involved. Optional: it serves the `secrets` skill, which works fine without it. Read `secrets` first for the file conventions and the rules about never reading or printing a value."
---

# 1Password CLI (`op`)

**This skill is optional and one-directional.** `secrets` owns the
`.env` / `.env.secrets` / `secrets.tmpl` convention and works whether or not 1Password is
in the picture. This skill adds one capability: resolving a repo's manifest into
`.env.secrets`. Read `secrets` first; the hard rules there apply here.

The only file this skill ever writes is **`.env.secrets`**, in the repo it is run from.

## Authentication: as the user, no app, no admin

Installing `op` gives you a **binary with no credentials**. `op` can authenticate three
ways, and only one fits per-user secrets on a machine with no GUI:

| | Identity | Reads the user's own vault | Needs the app | Needs an admin | Prompts |
| --- | --- | --- | --- | --- | --- |
| **Manual sign-in** (`op account add`) | **the user** | **yes** | **no** | **no** | password after 30 min idle |
| Service account token | a bot | no | no | **yes** | none |
| Connect server | a server | no | no | **yes** | none |

**Manual sign-in is what this skill sets up.** The trade is explicit and worth
understanding, because the alternatives look more convenient than they are:

- **A service account is not the user.** `op whoami` under one reports
  `User Type: SERVICE_ACCOUNT` with no link to whoever created it. 1Password therefore
  bars it from every built-in vault: *"You can't grant a service account access to your
  built-in Personal, Private, or Employee vault, or your default Shared vault."* Secrets
  tied to one person live in exactly those vaults. Its token is also a bearer credential
  anyone holding it can use, and creating one needs a permission an account owner grants.
- **There is no per-user API key.** 1Password does not offer a personal access token for
  reading items; a user's vault access is derived from their account password and Secret
  Key by design. Service accounts and Connect are the only long-lived credentials, and
  both are org-level.

So user-tied plus no-admin plus headless means a password prompt at pull time. That is a
property of what 1Password offers, not a choice this skill makes.

## Sessions, and why the prompt is rare

A session expires after **30 minutes of inactivity**. Any `op` command resets the clock.

This matters less than it sounds because `secrets` materializes values into a
**file**. `op` runs only when secrets *change*: one pull, then nothing until someone
rotates a value. It is not in the path of daily work, so a lapsed session costs one
password entry at the next pull, not a prompt every 30 minutes.

`scripts/secrets-pull` handles it: it reuses a live session, and otherwise signs in **for
that invocation only**, passing the token via `op --session` so it never enters the
caller's shell and cannot outlive the pull.

## Setup, once per machine

1. **Install `op`** with this skill's `scripts/install`. Homebrew,
   `brew install --cask 1password-cli` (a **cask**, not a core formula, so `--cask` is
   explicit rather than relying on auto-detection). If brew is missing it stops and points
   at `homebrew`.

2. **Add the account** with this skill's `scripts/signin`. It prompts for everything and
   remembers the email and sign-in address in `git config --global op.email` and
   `op.address`, so a re-run is usually two Enters:

   ```bash
   scripts/signin
   ```

   `op` then asks for the **Secret Key** and the **account password**. Neither is ever an
   argument, so neither reaches shell history or a process list. The Secret Key is in the
   1Password web UI under **your name (top right) then Manage account then Secret Key**,
   and it is needed once on this machine, not per pull.

3. **Verify** with `scripts/doctor`. Read-only, prints no secrets:

   | `STATE` | Meaning |
   | --- | --- |
   | `NO_CLI` | `op` not installed. Step 1. |
   | `NO_ACCOUNT` | No account on this machine. Step 2. |
   | `NO_SESSION` | Account present, no live session. Normal; the pull signs in. |
   | `OK` | Ready. |

## Filling `.env.secrets`

From the repo root:

```bash
scripts/secrets-pull            # first fill
scripts/secrets-pull --force    # overwrite an existing .env.secrets
```

The coordinator repo's Install Manifest links **`secrets-pull`** into `~/.local/bin` (a
`symlink` item pointing at this skill's `scripts/secrets-pull`), so from inside any repo the
command is just:

```bash
secrets-pull
```

**Do not wrap this in a mise task.** mise gives a task no TTY, even with `raw=true`, so
`op` cannot prompt for the password and the pull fails on any expired session. Run
`secrets-pull` directly.

It refuses to run when:

- there is no `secrets.tmpl` (the repo declares no secrets),
- **`.env.secrets` is not gitignored** in the repo. Checked **first**, before anything
  touches 1Password, because a secrets file that would get committed is worse than an auth
  problem and must surface either way,
- `op` is missing, or no account has been added,
- `.env.secrets` exists and `--force` was not given,
- there is no live session and no terminal to sign in from.

On success it prints the variable **names** it wrote and nothing else. Confirm with
`secrets`' `scripts/secrets-check`, which also reveals no values.

## The vault is the user's own

Because `op` authenticates as the user, references point at their **own** vault, so one
committed manifest serves everyone and each person resolves their own values:

```
GITHUB_TOKEN={{ op://Employee/widgetco-github-token/password }}
```

Note the **moustache braces**. `op inject` substitutes `{{ op://... }}` only; a bare
`op://...` is copied through literally, so the output would contain the reference text
instead of a secret and nothing would error. A bare reference is the form `op read` takes.

## Storing a new secret

```bash
printf '%s' "$token" | scripts/secret-set my-token --vault Employee   # from a pipe
scripts/secret-set my-token --vault Employee                          # hidden prompt
```

It signs in as you the same way `secrets-pull` does: a live session is reused, otherwise
`op` prompts once for this call. A piped value leaves no terminal for that prompt, so piping
needs a live session (`eval $(op signin)` first). The value arrives on stdin and rides to `op` in a JSON
template on **stdin**, never on the command line. It **refuses to overwrite** an existing item, because updating one would
force the value onto `op`'s argv; delete it in 1Password first.

Afterwards add the reference to `secrets.tmpl` and commit that, so the repo declares what
it now needs.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `op` not found | `scripts/install`. If brew is missing, read `homebrew` |
| "No accounts configured for use with 1Password CLI" | `scripts/signin` |
| Reads fail after a while | Session lapsed after 30 min idle. Just re-run the pull; it signs in |
| `[ERROR] 401` on a read | Same: sign in again |
| `secrets-pull` refuses over gitignore | Add `.env.secrets` to `.gitignore` |
| Output contains a literal `op://...` | The braces are missing in `secrets.tmpl` |
| A reference resolves for you but not a teammate | Expected: each person's items are in their own vault. A shared value belongs in a shared vault |
