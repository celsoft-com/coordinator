---
name: release
description: "MUST READ when your task is to release a repo: choosing the next version from the landings since its last release, bumping it where the repo keeps it, adding its CHANGELOG.md entry, and landing both in one commit so the repo's own CI publishes. Works for any repo, with or without a version file."
verified: 2026-11-07
---

# Release

You release a repo by landing one commit that bumps its version and adds its changelog entry. The
repo's own CI publishes when it sees the new version; you never publish anything yourself.

## 1. Find the last release

Take the first that exists:

1. **A version tag:** the newest tag that looks like a version (`v1.4.0`, `1.4.0`), by `git tag --sort=-v:refname`.
2. **The changelog:** the newest `## ` entry in CHANGELOG.md, and the commit that added it (`git log -1 --format=%H -S'## <its heading>' -- CHANGELOG.md`).
3. **None:** this is the first release, and everything the bus recorded is new.

## 2. Read what landed

Send `changes` with `repo`, `from` (that tag or commit; for a first release, the repo's first commit,
`git rev-list --max-parents=0 HEAD`), and no `to`, which reads up to the latest origin default branch.
Each answer is one landing, however many commits it had, with its title and one-line summary.

- **Nothing landed:** say so to the user and finish with `land` and `no_code: true`.
- **Before the bus kept summaries:** commits from before then have no landing; say in your plan that
  the entry covers only what the bus recorded.

## 3. Propose it as your plan

Your plan is the release itself:

- **The version:** major when a landing breaks how the repo is used, minor when one adds something,
  patch otherwise; and why, naming the landings that decided it.
- **Where it lives:** the file you will bump (below), or that the repo keeps none.
- **The entry:** one line per landing, in plain words a user of the repo would understand. Rewrite a
  summary that names slots, issues, or internals; never copy the challenges.

Check the version is not already out before you propose it: no tag of that name, and, for a package
the repo publishes, not on its registry (`npm view <name>@<version> version`, `pip index versions <name>`,
`cargo search <name>`).

## 4. Make the commit

1. **Bump the version** where the repo keeps it, and nowhere else:
   - `package.json` `version` (and its lockfile's top `version` when it has one: `npm install --package-lock-only`, or the repo's own package manager);
   - `pyproject.toml` `[project] version` or `[tool.poetry] version`;
   - `Cargo.toml` `[package] version` (and `Cargo.lock`, by `cargo update -p <name>`);
   - a `VERSION` file;
   - none of these: name the release by its date, `2026-11-20`, adding `.2` for a second one that day.
2. **Add the entry** to CHANGELOG.md, above every older entry, as `## <version> (<date>)` then its lines.
   Never change an older entry. A repo without the file gets one starting `# Changelog`.
3. **Commit both together** as `chore(release): <version>`.

## 5. Land it

Ask the user to approve landing it, with the version and the CHANGELOG.md diff, then send `land`.

- **Behind:** something landed first. Rebase, read `changes` again, and rewrite the entry; if the
  version or the entry changed, ask again before landing.
- **A PR repo:** a release PR can merge after others unless GitHub requires branches to be up to date
  before merging, and then the entry would miss them; say so to the user when you ask to land, so they
  can check the repo's branch protection.
- **After it lands:** tell the user the version. If the repo's CI fails to publish, re-running it
  finishes the release; the version is already on the default branch.
