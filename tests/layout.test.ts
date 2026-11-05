/** The layout service: where each live Session's pane belongs in Herdr, named as the page names it. */

import { expect, test } from 'vitest';
import { CONSOLE, now } from '../src/lib/server/model';
import { add, makeSystem } from './helpers';

test("each live agent belongs under its repo, named for its track with its tab named for the repo; the console keeps its name", async () => {
	const { system, herdr } = makeSystem();
	const cwd = '/dev/worktrees/web/login/acme/api';
	add(system, 'a', { track: 'web/login', repo: 'acme/api', cwd, pane: 'w7:p1', state: 'working' });
	add(system, 'c', { track: CONSOLE, type: CONSOLE, cwd: '/state/console', pane: 'w9:p1', state: 'idle' });
	add(system, 'ended', { track: 'old', repo: 'acme/api', cwd: '/x', pane: 'w2:p1', ended: now(), state: 'stopped' });
	add(system, 'starting', { track: 'new', repo: 'acme/api', cwd: '/y', state: 'starting' });
	await system.layout.align();
	expect(herdr.aligned).toEqual([[
		{ pane: 'w7:p1', space: 'web/login', tab: 'api', nest: { checkout: system.repos.checkout('acme/api'), path: cwd } },
		{ pane: 'w9:p1', space: CONSOLE, tab: CONSOLE }
	]]);
});
