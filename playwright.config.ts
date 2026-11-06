import { defineConfig } from '@playwright/test';

// The page is tested in the Google Chrome already on this machine, against real servers the tests start on the built page;
// in the Linux container, TEST_BROWSER=chromium takes Playwright's own Chromium, since Google ships no Chrome for Linux on ARM.
export default defineConfig({
	testDir: 'tests',
	testMatch: '**/*.spec.ts',
	timeout: 30_000,
	expect: { timeout: 8_000 },
	reporter: 'list',
	use: { channel: process.env.TEST_BROWSER === 'chromium' ? undefined : 'chrome', headless: true }
});
