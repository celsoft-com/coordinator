import { defineConfig } from '@playwright/test';
import { launch } from './tests/browser';

// The page is tested in the browser tests/browser.ts names, against real servers the tests start on the built page;
// globalSetup sweeps up the crash dumps headless Chrome leaves (tests/crashDumps.ts).
export default defineConfig({
	testDir: 'tests',
	globalSetup: './tests/globalSetup.ts',
	testMatch: '**/*.spec.ts',
	timeout: 30_000,
	expect: { timeout: 8_000 },
	reporter: 'list',
	use: launch
});
