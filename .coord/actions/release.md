+++
description = "Release the coordinator to npm: the next version and its CHANGELOG.md entry, landed as one commit CI publishes."
label = "Release"
view = "repo"
repos = [ "seanodell/coordinator" ]

+++

Release {{repo}} as @seanodell/coordinator. You land one commit; CI publishes it. Never run npm publish.

1. Last release: the newest `## x.y.z` heading in CHANGELOG.md, and the commit that added it: `git log -1 --format=%H -S'## x.y.z' -- CHANGELOG.md`.
2. What landed since: send `changes` with repo {{repo}} and `from` that commit. Each answer is one landing. If none, tell {{user}} there is nothing to release and finish with `land`, `no_code: true`.
3. Plan, as the plan skill says, with:
   - The version: while it is 0.x, minor when a landing changes how people install, run, or configure it, patch otherwise; name the landings that decided it.
   - The entry: one line per landing a user would notice, in their words. Never name slots, issues, tracks, people, or orgs, and never copy challenges. Leave out work only agents or this repo's developers see.
   - Check it is not out yet: `npm view @seanodell/coordinator@<version> version` prints nothing.
4. Once approved: set `version` in package.json, add `## <version> (<YYYY-MM-DD>)` and its lines at the top of CHANGELOG.md, under `# Changelog`, never changing older entries, and commit both as `chore(release): <version>`.
5. Ask {{user}} to approve landing it, showing the version and the CHANGELOG.md diff, then `land` with `end: true`.
   - Refused as behind: rebase, send `changes` again, and rewrite the entry; ask again if the version or entry changed.
6. After it lands, tell {{user}} the version. The release workflow on main tests it on Linux and publishes it; if that run fails, re-running it finishes the release.
