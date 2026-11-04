/** No test touches the live bus, Herdr, or Claude's real settings: each test gets folders of its own. */

import { join } from 'node:path';
import { afterAll, beforeEach, vi } from 'vitest';
import { defaults as herdrDefaults } from '../src/lib/server/herdr/transport';
import { defaults as claudeDefaults } from '../src/lib/server/herdr/integration';
import { paths } from '../src/lib/server/paths';
import { removeTmp, tmpPath } from './tmp';

beforeEach(() => {
	const tmp = tmpPath('coord-');
	vi.spyOn(paths, 'liveHome').mockReturnValue(join(tmp, 'live-never-used', '.coord'));
	vi.spyOn(paths, 'liveLegacy').mockReturnValue(join(tmp, 'live-never-used', 'tmp', 'v1'));
	vi.spyOn(paths, 'sandboxHome').mockReturnValue(join(tmp, 'sandbox-never-used'));
	// Herdr's default socket points nowhere, so only a test's own fake Herdr is ever reached.
	herdrDefaults.socket = join(tmp, 'no-herdr.sock');
	claudeDefaults.claudeSettings = join(tmp, 'no-claude-settings.json');
	for (const name of ['HERDR_PANE_ID', 'HERDR_WORKSPACE_ID', 'COORD_BUS', 'COORD_TOKEN']) delete process.env[name];
});

afterAll(removeTmp);
