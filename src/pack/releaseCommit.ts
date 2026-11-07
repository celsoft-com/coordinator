/** Whether the commit on main is a release commit, the one CI publishes: it changes package.json's version from its
 * parent's, and CHANGELOG.md's newest entry is that version. Any other commit publishes nothing, even after a failed
 * release, so a version always goes out from the commit the Release action landed. Run by release.yml with plain Node
 * before anything is installed, so it imports nothing but Node's own. */

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';

/** Why the commit is not a release commit, or null when it is. */
export function notRelease(version: string, parent: string | null, changelog: string): string | null {
	if (version === parent) return `the version stays ${version}`;
	const newest = /^## (\S+)/m.exec(changelog)?.[1];
	if (newest !== version) return newest ? `CHANGELOG.md's newest entry is ${newest}, not ${version}` : 'CHANGELOG.md has no entry';
	return null;
}

const versionOf = (json: string): string => (JSON.parse(json) as { version: string }).version;

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
	const version = versionOf(readFileSync('package.json', 'utf8'));
	let parent: string | null = null;
	try {
		parent = versionOf(execFileSync('git', ['show', 'HEAD^:package.json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
	} catch {
		// The first commit has no parent.
	}
	const why = notRelease(version, parent, readFileSync('CHANGELOG.md', 'utf8'));
	console.log(why ? `Not a release commit: ${why}.` : `Release commit for ${version}.`);
	if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `release=${!why}\n`);
}
