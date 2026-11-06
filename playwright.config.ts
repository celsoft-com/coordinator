import { defineConfig } from '@playwright/test';
import { launch } from './tests/browser';

// The page is tested in the browser tests/browser.ts names, against real servers the tests start on the built page.
export default defineConfig({
	testDir: 'tests',
	testMatch: '**/*.spec.ts',
	timeout: 30_000,
	expect: { timeout: 8_000 },
	reporter: 'list',
	use: launch
});
