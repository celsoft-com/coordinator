import { defineConfig } from '@playwright/test';

// The page is tested in the Google Chrome already on this Mac, against real servers the tests start on the built page.
export default defineConfig({
	testDir: 'tests',
	testMatch: '**/*.spec.ts',
	timeout: 30_000,
	expect: { timeout: 8_000 },
	reporter: 'list',
	use: { channel: 'chrome', headless: true }
});
