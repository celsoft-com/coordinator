/** Google Chrome crashes as it shuts down a headless browser that opened a page, and writes a 1.4MB crash dump into the
 * user's own Chrome profile each time, which nothing ever uploads or removes; no flag stops it. The page tests sweep those
 * dumps up after each run, matched by the command line Playwright launches Chrome with, so a real crash of the user's own
 * Chrome is kept. */

import { existsSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Chrome's Crashpad folders, on macOS and on Linux; whichever exist are swept. */
export const CRASHPAD = [
	join(homedir(), 'Library/Application Support/Google/Chrome/Crashpad'),
	join(homedir(), '.config/google-chrome/Crash Reports')
];

const REPORTS = ['new', 'pending', 'completed'];
const PLAYWRIGHT_HEADLESS = ['--headless', '--remote-debugging-pipe'].map((flag) => Buffer.from(flag));

/** Deletes the dumps under these Crashpad folders written at or after `since` by a headless Chrome Playwright launched,
 * and returns how many it deleted. */
export function sweepCrashDumps(since: number, crashpads = CRASHPAD): number {
	let swept = 0;
	for (const crashpad of crashpads)
		for (const folder of REPORTS.map((name) => join(crashpad, name)).filter((path) => existsSync(path)))
			for (const name of readdirSync(folder).filter((name) => name.endsWith('.dmp'))) {
				const dump = join(folder, name);
				if (statSync(dump).mtimeMs < since) continue;
				const bytes = readFileSync(dump);
				if (!PLAYWRIGHT_HEADLESS.every((flag) => bytes.includes(flag))) continue;
				rmSync(dump, { force: true });
				rmSync(join(crashpad, 'attachments', name.slice(0, -'.dmp'.length)), { recursive: true, force: true });
				swept++;
			}
	return swept;
}
