/** The browser the page is tested in: the Google Chrome already on this machine, or, with TEST_BROWSER=chromium as in the
 * Linux container, Playwright's own Chromium, since Google ships no Chrome for Linux on ARM. */
export const launch = { channel: process.env.TEST_BROWSER === 'chromium' ? undefined : 'chrome', headless: true };
