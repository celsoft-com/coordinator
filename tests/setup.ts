/** No test touches the live bus, Herdr, or Claude's real settings: each test gets folders of its own. */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, vi } from 'vitest';
import { defaults as herdrDefaults } from '../src/lib/server/herdr/transport';
import { defaults as claudeDefaults } from '../src/lib/server/herdr/integration';
import { paths } from '../src/lib/server/paths';

beforeEach(() => {
	const tmp = mkdtempSync(join(tmpdir(), 'coord-'));
	vi.spyOn(paths, 'liveState').mockReturnValue(join(tmp, 'live-never-used'));
	vi.spyOn(paths, 'sandboxState').mockReturnValue(join(tmp, 'sandbox-never-used'));
	// Herdr's default socket points nowhere, so only a test's own fake Herdr is ever reached.
	herdrDefaults.socket = join(tmp, 'no-herdr.sock');
	claudeDefaults.claudeSettings = join(tmp, 'no-claude-settings.json');
	for (const name of ['HERDR_PANE_ID', 'HERDR_WORKSPACE_ID', 'COORD_BUS', 'COORD_TOKEN']) delete process.env[name];
});
