+++
label = "Release"
view = "repo"
description = "Release the coordinator: one chore(release) commit, which CI publishes."
+++

Release {{repo}}. Find the last release: CHANGELOG.md's newest entry. Read what landed since the commit that added it, with the changes Message Type over that range. Propose the version (while 0.x, minor for a change in how the coordinator is installed, run, or configured, patch otherwise) and the CHANGELOG.md entry as your plan, and check npm lacks that version. Once approved, bump the version in package.json, add the entry at the top of CHANGELOG.md, commit both as `chore(release): x.y.z`, ask to land, and land it. Never publish: CI publishes the release commit once it is on main.
