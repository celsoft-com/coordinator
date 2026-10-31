---
name: netlify
description: "MUST READ before any Netlify work: deploying, linking a site, env vars, functions, logs, or local dev. Covers installing the netlify CLI via Homebrew when missing, auth, and which operations the CLI can and can't do."
---

# Netlify

Use the `netlify` CLI for anything Netlify. Reach for the dashboard or raw API only when the CLI genuinely can't do it.

## When the CLI isn't installed

**Don't preflight.** Just run the `netlify` command. If it fails with `command not found`, install and re-run:

```bash
brew install netlify-cli
```

Then retry the original command.

- **Homebrew is the install path.** Do not `npm install -g netlify-cli` on a dev machine: it scatters a global node install outside mise.
- **It's a big install.** The formula pulls `node`, `glib`, `vips`, `gettext`, so the first install takes minutes. Mention that before running it, then run it.
- **No brew?** Stop and tell the user; don't fall back to npm or curl.
- **CI is different.** In CI, install as a dev dependency (`npm install netlify-cli --save-dev`) and run via `npx netlify`: Homebrew is not appropriate there.
- **`ntl` is the built-in alias** for `netlify`. Write `netlify` in scripts and docs.

## Auth

```bash
netlify status        # who am I, which team, which project is linked
netlify login         # opens a browser
netlify switch        # change active account
```

- **Token is stored** at `~/Library/Preferences/netlify/config.json` on macOS.
- **`NETLIFY_AUTH_TOKEN`** in the environment overrides the stored token: the way to run non-interactively. Follow the `secrets` skill before touching it.
- **Never print the token.** Not with `cat`, not with `echo`, not into a log.
- **`netlify status` is the check.** Run it first when a command fails with a permissions or 401 error.

## Linking a project

A directory is linked to a Netlify project through `.netlify/state.json` (holding `siteId`). That file is normally **gitignored:** linking is per-machine and must be redone on a fresh clone.

```bash
netlify link          # interactive: pick from your projects
netlify unlink
netlify sites:list    # find the project name/ID
netlify sites:search <term>
```

- **`NETLIFY_SITE_ID`** env var links without the state file: use it for CI or one-off commands.
- **`--site <name-or-id>`** targets a project per-invocation, no link required.
- **`netlify init`** is for wiring up *continuous deployment* on a new project, not for linking an already-deployed one. Don't run it just to link.

## Deploying

```bash
netlify deploy                    # draft deploy, unique preview URL
netlify deploy --prod             # production
netlify deploy --prod --message "..."
```

- **It builds by default.** `netlify deploy` runs the build first; pass `--no-build` to upload a pre-built directory as-is.
- **`--dir <path>`** sets the publish directory, **`--functions <path>`** the functions directory. Both usually come from `netlify.toml`: only pass them if the config doesn't cover it.
- **`--json`** for machine-readable output. Use it when you need to extract the deploy URL rather than scraping stdout.
- **`--alias <name>`** gives a branch/preview deploy a stable subdomain (37 chars max).
- **`--trigger`** kicks a build on Netlify's builders from the connected repo, uploading nothing locally.
- **Confirm before `--prod`.** A production deploy is externally visible. Don't run it unless the user asked for a production deploy specifically.

## Local dev and build

```bash
netlify dev           # dev server with functions, redirects, env vars injected
netlify build         # run the production build locally, as Netlify would
netlify build --dry   # show the build stages without running them
netlify serve         # production build, served locally
netlify dev:exec <cmd>  # run any command with Netlify env vars injected
```

Prefer the project's own mise task or npm script (`mise run dev`, `npm run dev`) for plain frontend work. Use `netlify dev` when you need functions, redirects, edge functions, or the real env vars.

## Environment variables

```bash
netlify env:list                  # resolved values for the linked project
netlify env:get <KEY>
netlify env:set <KEY> <VALUE>
netlify env:unset <KEY>
netlify env:import .env           # bulk import
netlify env:clone --to <project>
```

- **These are secrets.** Follow the `secrets` skill. Don't echo values into the transcript; `env:list` alone is usually enough to confirm a key exists.
- **`--context <context>`** scopes a variable to `production` / `deploy-preview` / `branch-deploy`.

## Functions

```bash
netlify functions:list
netlify functions:create          # scaffold from a template
netlify functions:invoke <name>   # requires netlify dev running
netlify functions:serve
```

## Logs

```bash
netlify logs --since 1h
netlify logs --follow
netlify logs --source functions --function <name> --since 24h
netlify logs --json --since 1h
```

`--source` takes `functions`, `edge-functions`, or `deploy`. `--since`/`--until` take durations (`1h`, `24h`) or ISO 8601.

## Escape hatch

```bash
netlify api <methodName> --data '{"...": "..."}'
netlify api --list                # every available method
```

`netlify api` calls any Netlify API method with the CLI's stored auth. Use it when no first-class command covers what's needed: it beats hand-rolling `curl` with a token.

## Other commands worth knowing

| Command | Use |
|---|---|
| `netlify sites:create` | Create an empty project (advanced: CD setup is `netlify init`) |
| `netlify sites:delete` | Delete a project. **Destructive: confirm with the user first.** |
| `netlify clone <owner>/<repo>` | Clone a repo and link it in one step |
| `netlify open:admin` / `open:site` | Open the dashboard or the live URL |
| `netlify watch` | Block until the in-flight deploy finishes |
| `netlify blobs:*` | Read/write Netlify Blobs stores |
| `netlify teams:list` | List accessible teams |
| `netlify status:hooks` | Show the linked project's hooks |

## Terraform interop

If a repo manages Netlify through Terraform (`netlify/netlify` provider), respect the split:

- **The provider cannot create a site.** There is no `netlify_site` resource, only a data source. Sites are created out-of-band (`netlify sites:create`, the dashboard, or Netlify Drop) and then looked up by `name` or `id`.
- **Terraform owns** domain settings, build settings, env vars, deploy keys, DNS, and WAF on an existing site.
- **Don't set via CLI what Terraform manages:** `netlify env:set` on a Terraform-managed variable creates drift. Change the HCL and apply.

## Destructive operations

Always confirm with the user before:

- `netlify deploy --prod`
- `netlify sites:delete`
- `netlify env:unset` on a production context
- `netlify blobs:delete`
