+++
label = "Release"
view = "repo"
description = "Release the coordinator: one chore(release) commit, which CI publishes, followed until npm serves it."
+++

Release {{repo}} as @celsoft/coordinator: land one release commit, then follow it through CI to npm, showing where it is on your slot. Never publish yourself: CI publishes the release commit once it is on main.

Your slot shows the release with one badge, named `release`, set with `slot_badge` (slot: your slot, name: `release`, label, tone), and two properties, set with `slot_property`: `Version` and `Release run`. Keep the badge current at each step below.

1. Plan. Find the last release: CHANGELOG.md's newest entry. Read what landed since the commit that added it, with the `changes` Message Type over that range. Propose the version (while 0.x, minor for a change in how the coordinator is installed, run, or configured, patch otherwise) and the CHANGELOG.md entry as your plan, and check npm lacks that version: `npm view @celsoft/coordinator@<version> version --prefer-online` prints nothing.
2. Once the plan is approved, set the `Version` property to the version, with no link, and the badge to `Releasing` (info). Bump the version in package.json, add the entry at the top of CHANGELOG.md, commit both as `chore(release): <version>`, and ask {{user}} to approve landing it.
3. Land it with `land`, without `end`, so you stay up to follow it. If land refuses as behind, rebase, read `changes` again, rewrite the entry, and ask again if the version or entry changed.
4. Once it has landed, find the `release.yml` run for the landed commit: `gh run list --repo {{repo}} --workflow release.yml --commit <sha> --json databaseId,url,status,conclusion`. Set the `Release run` property to the run's id, linked to its url, and the badge to `Publishing` (info). If no run has started within 5 minutes, tell {{user}} and keep looking.
5. Watch the run in the background with `gh run watch <id> --repo {{repo}} --exit-status`, so you rest idle until it ends.
   - It fails: read why with `gh run view <id> --repo {{repo}} --log-failed`, set the badge to `Release failed` (danger), and send {{user}} a message with the cause in a few plain lines and the run's link, asking them to re-run it on GitHub, since you only read GitHub. Watch for the newest run for the commit (a re-run keeps its id with a new attempt; a new run has a new id, which replaces the `Release run` property), set the badge back to `Publishing`, and go on from step 5.
   - Its log says the commit is not a release commit: set `Release failed` and ask {{user}} what to do, quoting the reason.
6. Once the run succeeds, npm reviews the new version before it serves it. Check every minute with `npm view @celsoft/coordinator@<version> version --prefer-online` until it prints the version; if 30 minutes pass, tell {{user}} what it shows and keep checking.
7. Once npm serves it, set the `Version` property to the version, linked to `https://www.npmjs.com/package/@celsoft/coordinator/v/<version>`, and the badge to `Published` (success). Tell {{user}} the version is out, then finish with `land`, `no_code: true`, `end: true`, titled `Published <version> to npm`.
