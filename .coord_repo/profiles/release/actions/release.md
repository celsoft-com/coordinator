+++
label = "Release"
view = "repo"
description = "Release the coordinator: one chore(release) commit, which CI publishes, followed until npm serves it."
+++

Release {{repo}} as @celsoft/coordinator: land one release commit, then follow it to npm. Never publish yourself. Show the release on your slot: the badge `release` (slot_badge) and the properties `Version` and `Release run` (slot_property).

1. Plan: the last release is CHANGELOG.md's newest entry; read what landed since the commit that added it with `changes` over that range. Propose the version (while 0.x, minor for a change in how the coordinator is installed, run, or configured, patch otherwise) and the entry, and check `npm view @celsoft/coordinator@<version> version --prefer-online` prints nothing.
2. Once approved: set `Version` to the version and the badge to `Releasing` (info). Bump package.json, add the entry atop CHANGELOG.md, commit both as `chore(release): <version>`, and ask {{user}} to approve landing.
3. `land` without `end`, so you stay up.
4. Find the commit's run: `gh run list --repo {{repo}} --workflow release.yml --commit <sha>`. Set `Release run` to its id, linked, and the badge to `Publishing` (info). No run in 5 minutes: tell {{user}}.
5. Watch it in the background: `gh run watch <id> --repo {{repo}} --exit-status`. If it fails, read `gh run view <id> --repo {{repo}} --log-failed`, set `Release failed` (danger), message {{user}} the cause and link, and ask them to re-run it; follow the newest run for the commit, back at `Publishing`.
6. Once it succeeds, check the same `npm view` every minute until it prints the version; after 30 minutes, tell {{user}} what it shows and keep checking.
7. Set `Version` linked to `https://www.npmjs.com/package/@celsoft/coordinator/v/<version>` and the badge to `Published` (success), tell {{user}}, and finish with `land`, `no_code: true`, `end: true`, titled `Published <version> to npm`.
