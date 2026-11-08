/** Plans' live mockups in real Chrome: the coordinator's mockup is the real page with no server, and the plan page frames it. */

import { test as base, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join } from 'node:path';
import { tmpPath } from './helpers';
import { launch } from './browser';

const test = base.extend<{ dir: string }>({
	page: async ({ playwright }, use) => {
		const browser = await playwright.chromium.launch(launch);
		try {
			await use(await (await browser.newContext()).newPage());
		} finally {
			await browser.close();
		}
	},
	// One mockup built for the whole file, since a build takes a few seconds.
	dir: [
		async ({}, use) => {
			const dir = tmpPath();
			mkdirSync(join(dir, 'mockups'));
			execFileSync('pnpm', ['exec', 'tsx', 'mockups/build.ts', join(dir, 'mockups', 'page.html')], { stdio: 'pipe' });
			await use(dir);
			rmSync(dir, { recursive: true, force: true });
		},
		{ scope: 'worker' } as never
	]
});

const TYPES: Record<string, string> = { '.html': 'text/html', '.json': 'application/json' };

async function serve(dir: string): Promise<{ url: string; close: () => void }> {
	const server: Server = createServer((req, res) => {
		try {
			const path = join(dir, decodeURIComponent(new URL(req.url!, 'http://x').pathname));
			const body = readFileSync(path);
			res.writeHead(200, { 'Content-Type': TYPES[extname(path)] ?? 'text/plain' }).end(body);
		} catch {
			res.writeHead(404).end();
		}
	});
	await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
	const port = (server.address() as { port: number }).port;
	return { url: `http://127.0.0.1:${port}/`, close: () => server.close() };
}

test('the mockup is the real page on mock state, navigating with no server behind it', async ({ page, dir }) => {
	const html = readFileSync(join(dir, 'mockups', 'page.html'), 'utf8');
	expect(html).not.toMatch(/<script[^>]+src=/);
	expect(html).not.toMatch(/<link[^>]+stylesheet[^>]+href="\//);
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await page.goto('file://' + join(dir, 'mockups', 'page.html'));
	await expect(page.locator('nav [data-session]')).toHaveCount(4);
	await page.evaluate(() => (location.hash = '#i=' + encodeURIComponent('acme/api#fix-login')));
	await expect(page.locator('[data-issue-detail="acme/api#fix-login"]')).toContainText('It loops after sign in.');
	expect(errors).toEqual([]);
});

test('the plan page frames a mockup at phone and desktop widths, opens it full size, and closes it', async ({ page, dir }) => {
	copyFileSync('skills/default/skills/plan-page/assets/index.html', join(dir, 'index.html'));
	const plan = {
		title: 'A plan',
		sections: [{ title: 'The change', summary: 'One mockup.', lines: [{ label: 'Try it', text: 'Click through it.', mockups: [{ src: 'mockups/page.html', caption: 'The page' }] }] }]
	};
	writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan));
	const { url, close } = await serve(dir);
	try {
		await page.setViewportSize({ width: 900, height: 900 });
		await page.goto(url + 'index.html');
		const live = page.locator('.live');
		await expect(live).toHaveAttribute('data-anchor', 'mockup:mockups/page.html');
		const frame = live.locator('iframe');
		await expect(frame).toHaveCSS('width', '390px');
		await expect(page.frameLocator('.live iframe').locator('nav [data-session]').first()).toBeVisible();
		await live.getByRole('button', { name: 'Desktop' }).click();
		await expect(frame).toHaveCSS('width', '1280px');
		expect(await live.locator('.stage').evaluate((e) => e.getBoundingClientRect().width)).toBeLessThan(800);
		await live.getByRole('button', { name: 'Full size' }).click();
		const full = page.locator('dialog.full');
		await expect(full.locator('iframe')).toBeVisible();
		await full.getByRole('button', { name: 'Close' }).click();
		await expect(full).toHaveCount(0);
	} finally {
		close();
	}
});

test('the plan page draws a diagram with labelled arrows, bold terms, and italic modifiers', async ({ page, dir }) => {
	copyFileSync('skills/default/skills/plan-page/assets/index.html', join(dir, 'index.html'));
	const diagram = {
		nodes: [{ id: 'p', label: 'Profile' }, { id: 'a', label: 'Action', note: '*inside its* **Profile**' }, { id: 'r', label: 'Repo' }],
		edges: [{ from: 'p', to: 'a', label: 'holds many' }, { from: 'p', to: 'r', label: 'on for many', exception: true }]
	};
	const plan = { title: 'A plan', sections: [{ title: 'The data model', summary: 'One diagram.', lines: [{ label: 'Relations', text: 'A **Profile** *kept in a* **Repo**.', diagram }] }] };
	writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan));
	const { url, close } = await serve(dir);
	try {
		await page.goto(url + 'index.html');
		const d = page.locator('.diagram');
		await expect(d.locator('.d-node')).toHaveCount(3);
		await expect(d.locator('path.edge')).toHaveCount(2);
		await expect(d.locator('path.edge.exception')).toHaveCount(1);
		await expect(d.locator('.d-label')).toHaveText(['holds many', 'on for many']);
		const top = async (name: string) => (await d.locator('.d-node b', { hasText: new RegExp(`^${name}$`) }).boundingBox())!.y;
		expect(await top('Action')).toBeGreaterThan(await top('Profile'));
		await expect(page.locator('.row .text strong')).toHaveText(['Profile', 'Repo']);
		await expect(page.locator('.row .text em')).toHaveText('kept in a');
		await expect(page.locator('.row .label')).toHaveCSS('font-weight', '500');
	} finally {
		close();
	}
});

test('several mockups on one line show settings-style, switching screens, keeping the width picked, and at full size as a set', async ({ page, dir }) => {
	copyFileSync('skills/default/skills/plan-page/assets/index.html', join(dir, 'index.html'));
	const mockups = [
		{ src: 'mockups/page.html', label: 'Overview', text: 'The start.' },
		{ src: 'mockups/page.html#i=' + encodeURIComponent('acme/api#fix-login'), label: 'An issue', text: 'Open one.' }
	];
	writeFileSync(join(dir, 'plan.json'), JSON.stringify({ title: 'A plan', sections: [{ title: 'The mockup', summary: 'Two screens.', lines: [{ label: 'Screens', text: 'Pick one.', mockups }] }] }));
	const { url, close } = await serve(dir);
	try {
		await page.setViewportSize({ width: 1000, height: 900 });
		await page.goto(url + 'index.html');
		const set = page.locator('.mset');
		await expect(set.locator('.mset-nav button')).toHaveText(['OverviewThe start.', 'An issueOpen one.']);
		await expect(set.locator('.live')).toHaveCount(1);
		await expect(set.locator('.live')).toHaveAttribute('data-anchor', 'mockup:mockups/page.html');
		await set.locator('.live').getByRole('button', { name: 'Desktop' }).click();
		await set.locator('.mset-nav button', { hasText: 'An issue' }).click();
		await expect(set.locator('.mset-nav button.on')).toContainText('An issue');
		await expect(set.locator('.live')).toHaveAttribute('data-anchor', `mockup:${mockups[1].src}`);
		await expect(set.locator('.live iframe')).toHaveCSS('width', '1280px');
		await expect(page.frameLocator('.mset .live iframe').locator('[data-issue-detail="acme/api#fix-login"]')).toBeVisible();

		await set.getByRole('button', { name: 'Full size' }).click();
		const pop = page.locator('dialog.pop');
		await expect(pop.locator('.head b')).toHaveText('An issue');
		expect(await page.evaluate(() => document.activeElement?.tagName)).toBe('DIALOG');
		const box = await pop.locator('.pstage iframe').boundingBox();
		expect(box!.width).toBeGreaterThan(700);
		await pop.getByRole('button', { name: 'Phone' }).click();
		await expect(pop.locator('.pstage iframe')).toHaveCSS('width', '390px');
		await pop.locator('.mset-nav button', { hasText: 'Overview' }).click();
		await expect(pop.locator('.head b')).toHaveText('Overview');
		await expect(pop.locator('.pstage iframe')).toHaveAttribute('src', 'mockups/page.html');
		await pop.getByRole('button', { name: 'Close' }).click();
		await expect(pop).toHaveCount(0);
	} finally {
		close();
	}
});
