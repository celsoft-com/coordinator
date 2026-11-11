/** The Web Page in real Chrome against a real server: every fact shown is checked against the bus, and every action end to end. */

import { test as base, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tokenHash } from '../src/lib/server/bus';
import { addressOfIssue, USER, slotOf, type Session } from '../src/lib/server/model';
import { paths } from '../src/lib/server/paths';
import { shown } from '../src/lib/server/web/view';
import { pane } from '../src/lib/server/herdr';
import { Server } from '../src/lib/server/web/server';
import { Repos } from '../src/lib/server/repos';
import type { Resources } from '../src/lib/view';
import { apiCommit, clone, devRoot, FakeHerdr, saveProfile, seedSkills, skillFolder, tmpPath } from './helpers';
import { installedGroups } from '../src/lib/server/userSkills';
import { launch } from './browser';

type Fixtures = { server: Server; tmp: string; signed: Page; reading: Resources; homeFiles: Record<string, string> };

const test = base.extend<Fixtures>({
	// Installed Google Chrome quits once its last context closes, so each test gets its own browser rather than one shared.
	page: async ({ playwright }, use) => {
		const browser = await playwright.chromium.launch(launch);
		try {
			await use(await (await browser.newContext()).newPage());
		} finally {
			await browser.close();
		}
	},
	tmp: async ({}, use) => {
		const tmp = tmpPath();
		// No test touches the live bus.
		const live = paths.liveHome;
		paths.liveHome = () => join(tmp, 'live-never-used', '.coord');
		await use(tmp);
		paths.liveHome = live;
		rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
	},
	// This Mac's resources as the server samples them: plenty, unless a test changes them.
	reading: async ({}, use) => {
		await use({ memory: { available: 4, total: 8 }, swap: 1.5, disk: { free: 120, total: 460 }, load: { now: 3.2, cores: 8 } });
	},
	// Files in the server's Home before it starts, by path in the Home, such as a record file a clone came with.
	homeFiles: [{}, { option: true }],
	server: async ({ tmp, reading, homeFiles }, use) => {
		for (const [path, text] of Object.entries(homeFiles)) {
			mkdirSync(join(tmp, 'state', path, '..'), { recursive: true });
			writeFileSync(join(tmp, 'state', path), text);
		}
		// Haiku's stand-in: its first slug is one the fixture already has, so a draft must try again; "cannot say" drafts nothing.
		const drafter = async (text: string, avoid: string[] = []) =>
			text.includes('cannot say') ? null : { title: 'Login loops', type: 'bug' as const, slug: avoid.length ? 'login-loops' : 'fix-login' };
		// The track namer's stand-in: a distinctive name for whatever slug is already a track.
		const namer = async (_text: string, avoid: string[] = []) => `${avoid[0]}-routes-cleanup`;
		// The grouping call's stand-in: the issues that mention a cookie are one group, when there are two or more.
		const grouper = async (issues: { slug: string; text: string }[]) => {
			const cookie = issues.filter((i) => i.text.includes('cookie')).map((i) => i.slug);
			return cookie.length > 1 ? [{ issues: cookie, why: 'All change the session cookie.' }] : [];
		};
		const sample = async () => structuredClone(reading);
		// Herdr faked, so nothing the throttle does reaches the user's real panes.
		// Skills installed for Claude with npx skills, from one source, as its lock file records them.
		const installed = join(tmp, 'installed');
		skillFolder(join(installed, '.agents', 'skills', 'grilling'), 'Grill the user about a plan until every branch is settled.');
		skillFolder(join(installed, '.agents', 'skills', 'teach'), 'Teach a concept step by step.');
		writeFileSync(join(installed, '.agents', '.skill-lock.json'), JSON.stringify({ skills: { grilling: { source: 'mattpocock/skills' }, teach: { source: 'mattpocock/skills' } } }));
		const s = new Server({
			home: join(tmp, 'state'), webPort: 0, busPort: 0, track: false, launches: false, page: 'build', drafter, namer, grouper, sample, herdr: new FakeHerdr(),
			installed: () => installedGroups(installed)
		});
		s.system.config.change({ development_root: devRoot(tmp) });
		const cwd = join(devRoot(tmp), 'worktrees', 'pages-backups', 'acme', 'web');
		for (const session of [
			{ id: 'u1', track: 'pages-backups', type: 'free', parent: USER, repo: 'acme/web', state: 'working', pane: 'w1:p1', cwd },
			{ id: 's1', track: 'planning', type: 'free', parent: USER, repo: 'acme/api', state: 'idle', token: tokenHash('t-sean'), cwd: tmp },
			{ id: 'r1', track: 'api/review', type: 'free', parent: 'acme/api@planning', repo: 'acme/api', task: 'Review the <b>API</b> & fix it',
				state: 'working', status: 'reading routes', token: tokenHash('t1'), cwd: tmp },
			{ id: 'r2', track: 'api/review', type: 'free', parent: 'acme/api@api/review', repo: 'acme/web', task: 'Write tests', state: 'blocked',
				token: tokenHash('t2') },
			{ id: 't1', track: 'api/tests', type: 'free', parent: 'acme/api@planning', repo: 'acme/api', task: 'Test it', state: 'idle' },
			{ id: 'x1', track: 'old', type: 'free', parent: 'acme/api@planning', repo: 'acme/api', task: 'Old work', state: 'stopped',
				ended: '2099-01-01T00:00:00+00:00' }
		] as const)
			s.bus.addSession(session);
		await s.system.messaging.send('acme/api@api/review', 'message', { to: 'acme/web@api/review', text: 'please add tests for /users' });
		await s.system.messaging.send('acme/web@api/review', 'message', { to: USER, text: 'Need a decision: keep v1 routes? ' + 'x'.repeat(300) });
		await s.system.issues.open('acme/api@planning', 'fix-login', 'Fix the login redirect', 'It loops.', null);
		s.system.issues.take('acme/api@api/review', 'acme/api#fix-login');
		await seedSkills(s.system);
		await s.start();
		await use(s);
		await s.stop();
	},
	signed: async ({ page, server }, use) => {
		await signIn(page, server);
		await use(page);
	}
});

const url = (server: Server, path = '') => `http://127.0.0.1:${server.ports[1]}/${path}`;

async function signIn(page: Page, server: Server): Promise<void> {
	const token = server.auth.redeem(server.auth.newCode())!;
	await page.context().addCookies([{ name: server.cookie, value: token, url: url(server), secure: true, httpOnly: true }]);
	await page.goto(url(server));
	await page.locator('nav [data-session]').first().waitFor();
}

async function select(page: Page, id: string): Promise<void> {
	await page.evaluate((id) => (location.hash = '#s=' + encodeURIComponent(id)), id);
	await page.locator(`[data-detail="${id}"]`).waitFor();
}

const live = (server: Server): Record<string, Session> =>
	Object.fromEntries(shown(server.bus.snapshot().sessions).map((s) => [s.id, s]));

const dataOf = (page: Page, selector: string, attr: string) =>
	page.evaluate(([s, a]) => [...document.querySelectorAll<HTMLElement>(s)].map((e) => e.dataset[a]), [selector, attr] as const);

test('pairing in the browser signs in, and a wrong code does not', async ({ page, server }) => {
	await page.goto(url(server));
	await expect(page).toHaveURL(/\/pair$/);
	// A whole code filled in at once submits itself, as a paste does.
	await page.locator('.sd-code-cell').first().fill('WRNGWRNG');
	await expect(page.locator('body')).toContainText("That code didn't work");
	await page.locator('.sd-code-cell').first().fill(server.auth.newCode());
	await page.locator('nav [data-session]').first().waitFor();
	expect((await page.context().cookies()).map((c) => c.name)).toContain(server.cookie);
});

test('the pairing code is typed one box per character, skipping characters the alphabet leaves out', async ({ page, server }) => {
	await page.goto(url(server, 'pair'));
	const first = page.locator('.sd-code-cell').first();
	await expect(first).toBeEnabled();
	await first.focus();
	await page.keyboard.type('ab0c-d');
	const cells = () => page.locator('.sd-code-cell').evaluateAll((c) => c.map((x) => (x as HTMLInputElement).value).join(''));
	await expect.poll(cells).toBe('ABCD');
	await page.keyboard.press('Backspace');
	await expect.poll(cells).toBe('ABC');
	await expect(page.getByRole('button', { name: 'Pair browser' })).toBeDisabled();
	// The eighth character submits it; a wrong code says so and clears the boxes for another try.
	server.auth.newCode();
	await page.keyboard.type('DEFGH');
	await expect(page.locator('body')).toContainText("That code didn't work");
	await expect.poll(cells).toBe('');
});

test('every Session is shown under its track with an icon for its state and no chip', async ({ signed, server }) => {
	const sessions = live(server);
	expect((await dataOf(signed, 'nav [data-session]', 'session')).sort()).toEqual(Object.keys(sessions).sort());
	await expect(signed.locator('nav [data-test=chip]')).toHaveCount(0);
	for (const [id, s] of Object.entries(sessions)) {
		expect(await dataOf(signed, `nav [data-session="${id}"] [data-test=state]`, 'state')).toEqual([s.state]);
		const next = await signed.evaluate((id) => document.querySelector(`nav [data-session="${id}"] [data-test=state]`)!.nextElementSibling!.classList.contains('sd-nav-label'), id);
		expect(next).toBe(true);
		const track = await signed.evaluate((id) => (document.querySelector(`nav [data-session="${id}"]`)!.closest('[data-track]') as HTMLElement).dataset.track, id);
		expect(track).toBe(s.track);
	}
});

test('tracks nest by slash, and a shared track lists one slot per repo', async ({ signed }) => {
	expect(await dataOf(signed, '#sessions > [data-track]', 'track')).toEqual(['api', 'old', 'pages-backups', 'planning']);
	expect(await dataOf(signed, '[data-track="api"] [data-track]', 'track')).toEqual(['api/review', 'api/tests']);
	const entries = await signed.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>('[data-track="api/review"] [data-session]')].map((e) => [e.dataset.session, e.querySelector('.sd-nav-label')!.textContent])
	);
	expect(entries).toEqual([['r1', 'acme/api'], ['r2', 'acme/web']]);
	await expect(signed.locator('[data-track="api/tests"] .sd-nav-label')).toHaveText('tests');
	await expect(signed.locator('[data-track="api/tests"] [data-test=repo]')).toHaveText('acme/api');
});

test('clicking a slot in the sidebar names its spaces and tab in Herdr, switches Herdr to its pane, and an ended one offers Clean up once', async ({ signed, server }) => {
	const herdr = server.system.herdr as FakeHerdr;
	herdr.panesNow = [pane('w1:p1', { workspace: 'w1', claudeSession: 'u1' })];
	await signed.locator('nav [data-session="u1"] a').click();
	await expect(signed).toHaveURL(/#s=u1/);
	await expect.poll(() => herdr.focused).toEqual(['w1:p1']);
	const tidied = herdr.aligned.findIndex((spots) => spots.length === 1 && spots[0].pane === 'w1:p1');
	expect(herdr.aligned[tidied][0]).toMatchObject({ space: 'pages-backups', tab: 'pages-backups' });
	expect(herdr.repoSpaces[tidied]).toEqual([{ checkout: server.system.repos.checkout('acme/web'), label: 'a/web' }]);
	await expect(signed.locator('#switch-warning')).toBeHidden();
	await signed.locator('nav [data-session="x1"] a').click();
	await expect(signed).toHaveURL(/#s=x1/);
	const dialog = signed.locator('#cleanup-dialog');
	await expect(dialog).toBeVisible();
	await expect(dialog).toContainText('Clean up acme/api@old');
	await expect(signed.locator('#switch-warning')).toBeHidden();
	expect(server.bus.session('x1').cleanup_offered).toBe(true);
	await signed.keyboard.press('Escape');
	await expect(dialog).toBeHidden();
	await signed.locator('nav [data-session="u1"] a').click();
	await signed.locator('nav [data-session="x1"] a').click();
	await expect(signed).toHaveURL(/#s=x1/);
	await expect(dialog).toBeHidden();
	await expect(signed.locator('#switch-warning')).toBeHidden();
	expect(herdr.focused).toEqual(['w1:p1', 'w1:p1']);
});

test('switching to a paused slot, or a pane Herdr refuses, warns why Herdr did not switch', async ({ signed, server }) => {
	const herdr = server.system.herdr as FakeHerdr;
	server.bus.updateSession('t1', { state: 'paused', ended: '2026-01-01T00:00:00+00:00' });
	await signed.locator('nav [data-session="t1"] a').click();
	await expect(signed.locator('#switch-warning')).toContainText('was paused by the throttle when memory ran short');
	await signed.keyboard.press('Escape');
	await expect(signed.locator('#switch-warning')).toBeHidden();
	herdr.panesNow = [];
	await signed.locator('nav [data-session="u1"] a').click();
	await expect(signed.locator('#switch-warning')).toContainText('Herdr could not switch to the pane of acme/web@pages-backups: pane.focus: no such pane');
	expect(herdr.focused).toEqual([]);
});

test('selecting a Session shows its track, uuid, repo, task, and only its messages', async ({ signed, server }) => {
	for (const [id, s] of Object.entries(live(server))) {
		await select(signed, id);
		await expect(signed.locator('[data-detail] [data-test=track]')).toHaveText(s.track);
		await expect(signed.locator('[data-detail] [data-test=uuid]')).toHaveText(id);
		await expect(signed.locator('[data-detail] [data-test=repo]')).toHaveText(s.repo!);
		await expect(signed.locator('[data-detail] [data-test=slot]')).toHaveText(slotOf(s)!);
		if (s.task) await expect(signed.locator('[data-detail] [data-test=task]')).toHaveText(s.task);
		else await expect(signed.locator('[data-detail] [data-test=task]')).toHaveCount(0);
		const slot = slotOf(s);
		const want = server.bus.snapshot().messages.filter((m) => m.from === slot || m.to === slot).map((m) => String(m.id)).reverse();
		expect(await dataOf(signed, '#thread [data-msg]', 'msg')).toEqual(want);
		const selected = await signed.evaluate(() => (document.querySelector('nav [aria-current=page]')!.closest('[data-session]') as HTMLElement).dataset.session);
		expect(selected).toBe(id);
	}
});

test('the browser tab names the page it shows, short, without the org', async ({ signed, server }) => {
	await expect(signed).toHaveTitle('Overview');
	await select(signed, 'r1');
	await expect(signed).toHaveTitle('api@api/review');
	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#fix-login')));
	await expect(signed).toHaveTitle('#fix-login');
	await signed.goto(url(server, '#issues'));
	await expect(signed).toHaveTitle('Issues');
	await signed.goto(url(server, '#r=' + encodeURIComponent('acme/api')));
	await expect(signed).toHaveTitle('api');
	await signed.goto(url(server, '#rs=' + encodeURIComponent('acme/api')));
	await expect(signed).toHaveTitle('Settings · api');
	await signed.goto(url(server, '#repos'));
	await expect(signed).toHaveTitle('Repos');
	await signed.goto(url(server, '#skills'));
	await expect(signed).toHaveTitle('Skills');
	await signed.goto(url(server, '#settings'));
	await expect(signed).toHaveTitle('Settings');
	await signed.goto(url(server, '#'));
	await expect(signed).toHaveTitle('Overview');
});

test("a slot's Repo row links to its repo's page when the bus keeps the repo", async ({ signed, server }) => {
	const [id, s] = Object.entries(live(server)).find(([, s]) => s.repo === 'acme/api')!;
	await select(signed, id);
	await signed.locator(`[data-detail] [data-repo-link="${s.repo}"]`).click();
	await expect(signed.locator(`[data-repo-detail="${s.repo}"]`)).toBeVisible();
	const [unkept] = Object.entries(live(server)).find(([, s]) => s.repo === 'acme/web')!;
	await select(signed, unkept);
	await expect(signed.locator('[data-detail] [data-test=repo]')).toHaveText('acme/web');
	await expect(signed.locator('[data-detail] [data-repo-link]')).toHaveCount(0);
});

test('messages to user and the log match the bus and name Sessions by slot', async ({ signed, server }) => {
	const msgs = server.bus.snapshot().messages;
	expect(await dataOf(signed, '#inbox [data-msg]', 'msg')).toEqual(msgs.filter((m) => m.to === USER).map((m) => String(m.id)).reverse());
	expect(await dataOf(signed, '#log [data-msg]', 'msg')).toEqual(msgs.map((m) => String(m.id)).reverse());
	await expect(signed.locator('#inbox')).toContainText('keep v1 routes?');
	await expect(signed.locator(`#log [data-msg="${msgs[0].id}"] .name`)).toHaveText('acme/api@api/review → acme/web@api/review');
});

test('task text is shown as text, never HTML', async ({ signed }) => {
	await select(signed, 'r1');
	await expect(signed.locator('[data-detail] b')).toHaveCount(0);
	await expect(signed.locator('[data-test=task]')).toContainText('<b>API</b>');
});

test('The user sends a message from the page', async ({ signed, server }) => {
	await select(signed, 'r1');
	await signed.locator('[data-to="acme/api@api/review"]').click();
	await expect(signed.locator('#send-dialog dialog')).toHaveJSProperty('open', true);
	await expect(signed.locator('#to')).toHaveValue('acme/api@api/review');
	await signed.locator('#text').fill('carry on');
	await signed.locator('button[data-form=send]').click();
	await expect(signed.locator('#send-dialog dialog')).toHaveJSProperty('open', false);
	const last = server.bus.snapshot().messages.at(-1)!;
	expect([last.from, last.to, last.body.text]).toEqual([USER, 'acme/api@api/review', 'carry on']);
	await expect(signed.locator('#thread')).toContainText('carry on');
});

test('The user starts and stops an agent from the page', async ({ signed, server }) => {
	await signed.locator('#open-start').click();
	await expect(signed.locator('#start-dialog dialog')).toHaveJSProperty('open', true);
	expect(await signed.locator('#repo option').evaluateAll((o) => o.map((x) => (x as HTMLOptionElement).value))).toEqual(['', 'acme/api']);
	await signed.locator('#track').fill('survey/api');
	await signed.locator('#task').fill('survey the repo');
	await signed.locator('#repo').selectOption('acme/api');
	await signed.locator('button[data-form=start]').click();
	await expect(signed.locator('[data-detail] [data-test=track]')).toHaveText('survey/api');
	const rec = server.bus.liveAt('acme/api@survey/api')!;
	expect([rec.parent, rec.task, rec.repo]).toEqual([USER, 'survey the repo', 'acme/api']);
	await expect(signed.locator('[data-track="survey/api"] [data-test=repo]')).toHaveText('acme/api');
	await signed.locator(`[data-stop="${slotOf(rec)}"]`).click();
	await signed.locator(`nav [data-session="${rec.id}"] a.ended`).waitFor();
	expect(server.bus.session(rec.id).ended).not.toBeNull();
});

for (const [track, repo, why] of [
	['k', 'acme/gone', 'no repo acme/gone'],
	['api/tests', 'acme/api', 'acme/api@api/tests already has an agent running']
] as const) {
	test(`a refused start says why and stays open: ${track}`, async ({ signed }) => {
		await signed.locator('#open-start').click();
		await signed.evaluate(() => (document.getElementById('repo') as HTMLSelectElement).add(new Option('acme/gone')));
		await signed.locator('#track').fill(track);
		await signed.locator('#task').fill('x');
		await signed.locator('#repo').selectOption(repo);
		await signed.locator('button[data-form=start]').click();
		await expect(signed.locator('#start-note')).toContainText(why);
		await expect(signed.locator('#start-dialog dialog')).toHaveJSProperty('open', true);
	});
}

test('a track that breaks a rule is flagged as it is typed, and Start waits', async ({ signed }) => {
	await signed.locator('#open-start').click();
	const start = signed.locator('button[data-form=start]');
	await signed.locator('#repo').selectOption('acme/api');
	for (const [track, why] of [
		['a..b', 'A track is a git branch name of at most 100 characters'],
		['Main', 'Main is the default branch of acme/api. Name a track of its own.'],
		['API/Tests', 'API/Tests differs from api/tests only by case. Name it api/tests or something else.']
	] as const) {
		await signed.locator('#track').fill(track);
		await expect(signed.locator('#track-note')).toContainText(why);
		await expect(signed.locator('#track')).toHaveAttribute('aria-invalid', 'true');
		await expect(start).toBeDisabled();
	}
	await signed.locator('#track').fill('Survey/API');
	await expect(signed.locator('#track-note')).toContainText('A git branch name.');
	await expect(start).toBeEnabled();
});

test('the page follows the bus as it changes', async ({ signed, server }) => {
	server.bus.updateSession('r1', { state: 'idle', status: 'done reading' });
	await server.system.messaging.send('acme/api@api/review', 'message', { to: USER, text: 'all done' });
	await expect(signed.locator('nav [data-session="r1"] [data-test=state]')).toHaveAttribute('data-state', 'idle');
	await expect(signed.locator('#inbox')).toContainText('all done');
	await select(signed, 'r1');
	await expect(signed.locator('[data-detail] [data-test=status]')).toContainText('done reading');
});

test('a Session whose pane closes stays in the sidebar dimmed until forgotten', async ({ signed, server }) => {
	await expect(signed.locator('nav [data-session="u1"] a:not(.ended)')).toHaveCount(1);
	server.system.tracker.sync([]);
	await signed.locator('nav [data-session="u1"] a.ended').waitFor();
});

test('a slot shows once as its live agent else its latest, and an ended slot can be messaged', async ({ signed, server }) => {
	await expect(signed.locator('nav [data-session="x1"] a.ended')).toHaveCount(1);
	await select(signed, 'x1');
	await expect(signed.locator('[data-detail] [data-to="acme/api@old"]')).toHaveCount(1);
	await expect(signed.locator('[data-detail] [data-stop]')).toHaveCount(0);
	server.bus.addSession({ ...server.bus.session('x1'), id: 'x2', ended: null, state: 'idle', started: '2099-02-01T00:00:00+00:00' });
	await signed.locator('nav [data-session="x2"]').waitFor();
	await expect(signed.locator('nav [data-session="x1"]')).toHaveCount(0);
});

test('posts need the CSRF token', async ({ signed }) => {
	const status = await signed.evaluate(() => fetch('act', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.status));
	expect(status).toBe(403);
});

test('nothing overflows at phone width', async ({ page, server }) => {
	await page.setViewportSize({ width: 390, height: 900 });
	await signIn(page, server);
	for (const view of ['', 'r1', 'u1']) {
		if (view) await select(page, view);
		const wide = await page.evaluate(() =>
			[...document.querySelectorAll('main *')].filter((e) => e.getBoundingClientRect().right > 391).map((e) => e.tagName + '#' + e.id)
		);
		expect(wide, view).toEqual([]);
	}
	// The top bar stays one row, its actions on it.
	expect(await page.evaluate(() => document.querySelector('.topbar')!.getBoundingClientRect().height)).toBeLessThanOrEqual(48);
	for (const id of ['open-issue', 'open-send', 'open-start'])
		expect(await page.evaluate((id) => document.getElementById(id)!.getBoundingClientRect().bottom, id), id).toBeLessThanOrEqual(48);
	await page.locator('#menu').click();
	await expect.poll(() => page.evaluate(() => document.querySelector('nav')!.getBoundingClientRect().left)).toBeGreaterThanOrEqual(0);
	await page.locator('nav [data-session="r2"] a').click();
	await page.locator('[data-detail="r2"]').waitFor();
	await expect.poll(() => page.evaluate(() => document.body.classList.contains('open'))).toBe(false);
});

test("a button's icon sits centered on its text with a gap, and alone in the middle at phone width", async ({ page, server }) => {
	const measure = (sel: string) =>
		page.evaluate((sel) => {
			const b = document.querySelector(sel)!.getBoundingClientRect();
			const i = document.querySelector(`${sel} .sd-icon`)!.getBoundingClientRect();
			const t = document.querySelector(`${sel} .sd-btn-label`)!.getBoundingClientRect();
			return { icon: i.top + i.height / 2, text: t.top + t.height / 2, gap: t.left - i.right, iconMid: i.left + i.width / 2, mid: b.left + b.width / 2 };
		}, sel);
	await signIn(page, server);
	await select(page, 'r1');
	for (const sel of ['#open-issue', '#open-send', '#open-start', '[data-to]']) {
		const m = await measure(sel);
		expect(Math.abs(m.icon - m.text), sel).toBeLessThanOrEqual(1);
		expect(m.gap, sel).toBeGreaterThanOrEqual(6);
	}
	await page.setViewportSize({ width: 390, height: 900 });
	for (const sel of ['#open-issue', '#open-send', '#open-start']) {
		const m = await measure(sel);
		expect(Math.abs(m.iconMid - m.mid), sel).toBeLessThanOrEqual(1);
	}
});

test('the status is shown in the main area beside the state chip and never in the sidebar', async ({ signed }) => {
	await expect(signed.locator('nav.sd-sidebar')).not.toContainText('reading routes');
	await select(signed, 'r1');
	await expect(signed.locator('[data-detail] [data-test=chip]').first()).toHaveText('working');
	await expect(signed.locator('[data-detail] [data-test=status]')).toContainText(/^reading routes/);
	await select(signed, 't1');
	await expect(signed.locator('[data-detail] [data-test=status]')).toHaveCount(0);
});

test('a slot\'s icon says waiting on you first, then landed, PR open, and landing from its stage, each with its word', async ({ signed, server }) => {
	const icon = signed.locator('nav [data-session="r1"] [data-test=state]');
	await expect(icon.locator('svg')).toHaveCount(1);
	server.bus.updateSession('r1', { stage: 'pr_open' });
	await expect(icon).toHaveAttribute('data-state', 'pr_open');
	await expect(icon).toHaveAttribute('aria-label', 'PR open');
	server.bus.updateSession('r1', { stage: 'landing' });
	await expect(icon).toHaveAttribute('data-state', 'landing');
	await server.system.messaging.send('acme/api@api/review', 'ask', { kind: 'done', text: 'Land it?' });
	await expect(icon).toHaveAttribute('data-state', 'waiting');
	await expect(icon).toHaveAttribute('title', 'waiting on you: done');
	await server.system.messaging.send('acme/api@api/review', 'message', { to: 'user', text: 'landing it' });
	server.bus.updateSession('r1', { stage: 'landed', state: 'gone', ended: '2026-01-01T00:00:00+00:00' });
	await expect(icon).toHaveAttribute('data-state', 'landed');
	await expect(icon).toHaveAttribute('aria-label', 'landed');
});

test("the stage shows beside Herdr's state, never in the sidebar, and a landed slot's link replaces its description", async ({ signed, server }) => {
	await select(signed, 'r1');
	await expect(signed.locator('[data-detail] [data-test=stage]')).toHaveText('planning');
	await expect(signed.locator('nav.sd-sidebar [data-test=stage]')).toHaveCount(0);
	const { short, full } = apiCommit(server.system);
	await server.system.messaging.send('acme/api@api/review', 'landed', { commit: short });
	await expect(signed.locator('[data-detail] [data-test=stage]')).toHaveText('landed');
	await expect(signed.locator('[data-detail] [data-test=status]')).toHaveText(`Landed: https://github.com/acme/api/commit/${full}`);
	await signed.locator('[data-trash="r1"]').click();
	await expect(signed.locator('#cleanup-dialog [data-test=not-landed]')).toHaveCount(0);
	await expect.poll(() => signed.evaluate(() => document.querySelector<HTMLInputElement>('[data-step=worktree]')?.checked)).toBe(true);
});

test('an agent stuck before Claude says where to answer', async ({ page, server }) => {
	server.bus.addSession({ id: 'z9', track: 'stuck', type: 'free', parent: USER, repo: 'acme/api', task: 'x', pane: 'w1:p7', started: '2020-01-01T00:00:00+00:00' });
	await signIn(page, server);
	await select(page, 'z9');
	await expect(page.locator('[data-test=waiting]')).toContainText('pane w1:p7');
	await select(page, 'r1');
	await expect(page.locator('[data-test=waiting]')).toHaveCount(0);
});

test('settings are a view of the kit\'s Settings, each valid change saved on the bus at once', async ({ signed, server, tmp }) => {
	await signed.locator('#open-settings').click();
	const view = signed.locator('[data-view=settings]');
	const wake = view.getByRole('spinbutton', { name: 'Wake budget' });
	await expect(wake).toHaveValue('12');
	await wake.fill('0');
	await expect(view.locator('.sd-field-error')).toHaveText('At least 1.');
	await wake.fill('30');
	await expect.poll(() => server.bus.storedSettings().wake_budget).toBe(30);
	await view.getByRole('textbox', { name: 'Development folder' }).fill('/no/such');
	await expect(view.locator('.sd-field-error')).toContainText('no repos folder');
	await view.getByRole('textbox', { name: 'Development folder' }).fill(join(tmp, 'Development'));
	await expect(view.locator('.sd-field-error')).toHaveCount(0);
	await expect(view.getByRole('switch', { name: /Remote Control/ })).toHaveCount(0);
	await view.getByRole('button', { name: 'Throttle' }).click();
	await view.getByRole('spinbutton', { name: 'Soft limit: available memory' }).fill('20');
	await expect.poll(() => server.bus.storedSettings()).toMatchObject({
		development_root: join(tmp, 'Development'), wake_budget: 30, soft_available_percent: 20
	});
	await expect(view.getByRole('switch', { name: 'Throttle' })).toHaveAttribute('aria-checked', 'true');
	await signed.reload();
	await expect(signed.locator('[data-view=settings]').getByRole('spinbutton', { name: 'Wake budget' })).toHaveValue('30');
});

test('the Issues view lists held issues on their own tab, and an issue shows its holder and comments', async ({ signed, server }) => {
	await signed.locator('#issues-link').click();
	await expect(signed.locator('[role=tab]:has-text("Held") .sd-tab-count')).toHaveText('1');
	await expect(signed.locator('[data-view="issues"] [data-issue]')).toHaveCount(0);
	await signed.getByRole('tab', { name: /^Held/ }).click();
	await signed.locator('[data-view="issues"] [data-issue="acme/api#fix-login"]').waitFor();
	await expect(signed.locator('#issue-count')).toHaveText('1');
	await expect(signed.locator('[data-issue="acme/api#fix-login"]')).toContainText('Held by acme/api@api/review');
	await expect(signed.locator('[data-issue="acme/api#fix-login"] [data-test=issue-state]')).toHaveText('Held');
	await expect(signed.locator('[data-issue="acme/api#fix-login"] [data-move]')).toHaveCount(0);
	await signed.locator('[data-issue="acme/api#fix-login"] a.mono').click();
	await signed.locator('[data-issue-detail="acme/api#fix-login"]').waitFor();
	await expect(signed.locator('[data-test=issue-title]')).toHaveText('Fix the login redirect');
	await expect(signed.locator('[data-test=description]')).toHaveText('It loops.');
	await signed.locator('[data-comment="acme/api#fix-login"]').click();
	await signed.locator('#comment-text').fill('try the new cookie path');
	await signed.locator('button[data-form=comment]').click();
	await expect(signed.locator('#comments')).toContainText('try the new cookie path');
	expect(server.bus.issue('acme/api#fix-login')!.comments.at(-1)!.by).toBe(USER);
	await signed.locator('[data-close-issue="acme/api#fix-login"]').click();
	await signed.locator('#close-text').fill('fixed');
	await signed.locator('button[data-form=close]').click();
	await expect(signed.locator('[data-test=issue-state]')).toHaveText('Closed');
	expect(server.bus.issue('acme/api#fix-login')!.state).toBe('closed');
});

test('a blocked issue is marked with what it waits on, and its page links both ways, adds, and drops a dependency', async ({ signed, server }) => {
	await server.system.issues.open(USER, 'base', 'Base', '', 'acme/api');
	await server.system.issues.open(USER, 'next', 'Next', '', 'acme/api', null, null, ['acme/api#base']);
	await server.system.issues.open(USER, 'free', 'Free', '', 'acme/api');
	for (const [slug, landed] of [['done', true], ['dropped', false]] as const) {
		await server.system.issues.open(USER, slug, slug, '', 'acme/api');
		server.bus.changeIssue(`acme/api#${slug}`, (i) => void Object.assign(i, { state: 'closed', landed }));
	}
	await signed.locator('#issues-link').click();
	const next = signed.locator('[data-view=issues] [data-issue="acme/api#next"]');
	await expect(next.locator('[data-test=blocked]')).toHaveText('Blocked');
	await expect(next.locator('[data-test=waits-on]')).toContainText('waits on base');
	await expect(next.locator('[data-track-issue], [data-pass-issue]')).toHaveCount(0);
	await expect(signed.locator('[data-issue="acme/api#base"] [data-test=blocked]')).toHaveCount(0);
	await next.locator('[data-test=waits-on] a').click();
	await signed.locator('[data-issue-detail="acme/api#base"]').waitFor();
	await expect(signed.locator('[data-waiter="acme/api#next"]')).toBeVisible();
	await signed.locator('[data-waiter="acme/api#next"] a').click();
	await signed.locator('[data-issue-detail="acme/api#next"]').waitFor();
	await expect(signed.locator('[data-blocker="acme/api#base"]')).toContainText('Open');
	await expect(signed.locator('[data-track-issue="acme/api#next"]')).toHaveCount(0);

	await signed.locator('[data-block-issue="acme/api#next"]').click();
	await expect(signed.locator('#block-on option[value="acme/api#free"]')).toHaveCount(1);
	await expect(signed.locator('#block-on option[value="acme/api#done"], #block-on option[value="acme/api#dropped"]')).toHaveCount(0);
	await signed.locator('#block-on').selectOption('acme/api#free');
	await signed.locator('button[data-form=issue-block]').click();
	await expect(signed.locator('[data-blocker="acme/api#free"]')).toBeVisible();
	expect(server.bus.issue('acme/api#next')!.blocked_by).toEqual(['acme/api#base', 'acme/api#free']);

	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#base')));
	await signed.locator('[data-block-issue="acme/api#base"]').click();
	await signed.locator('#block-on').selectOption('acme/api#next');
	await signed.locator('button[data-form=issue-block]').click();
	await expect(signed.locator('#block-dialog')).toContainText('acme/api#next waits on acme/api#base, so acme/api#base cannot wait on acme/api#next');
	expect(server.bus.issue('acme/api#base')!.blocked_by).toEqual([]);
	await signed.keyboard.press('Escape');

	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#next')));
	await signed.locator('[data-unblock="acme/api#base"]').click();
	await signed.locator('[data-unblock="acme/api#free"]').click();
	await expect(signed.locator('[data-test=blocked]')).toHaveCount(0);
	await expect(signed.locator('[data-track-issue="acme/api#next"]')).toBeVisible();
	expect(server.bus.issue('acme/api#next')!.blocked_by).toEqual([]);
});

test('each tab lists only its own issues, and All lists every one', async ({ signed, server }) => {
	await server.system.issues.open(USER, 'free', 'Free', '', 'acme/api');
	await server.system.issues.open(USER, 'done', 'Done', '', 'acme/api');
	await server.system.issues.close(USER, 'acme/api#done', 'n');
	await signed.locator('#issues-link').click();
	const listed = () => dataOf(signed, '[data-view=issues] [data-issue]', 'issue');
	await expect.poll(listed).toEqual(['acme/api#free']);
	await signed.getByRole('tab', { name: /^Held/ }).click();
	await expect.poll(listed).toEqual(['acme/api#fix-login']);
	await signed.getByRole('tab', { name: /^Closed/ }).click();
	await expect.poll(listed).toEqual(['acme/api#done']);
	await signed.getByRole('tab', { name: /^All/ }).click();
	await expect.poll(listed).toEqual(['acme/api#free', 'acme/api#fix-login', 'acme/api#done']);
	server.system.issues.release('acme/api@api/review', 'acme/api#fix-login');
	await signed.getByRole('tab', { name: /^Open/ }).click();
	await expect.poll(listed).toEqual(['acme/api#free', 'acme/api#fix-login']);
});

test("a slot's page lists the issues it finished, each linking to its issue, and a closed issue links back to its slot", async ({ signed, server }) => {
	await server.system.issues.open(USER, 'expiry', 'Expire idle sessions', '', 'acme/api');
	server.system.issues.take('acme/api@api/review', 'acme/api#expiry');
	server.system.issues.close('acme/api@api/review', 'acme/api#expiry', 'Idle sessions expire after 30 minutes', true);
	await server.system.issues.open(USER, 'other', 'Closed by the user', '', 'acme/api');
	await server.system.issues.close(USER, 'acme/api#other', 'n');
	await select(signed, 'r1');
	const finished = signed.locator('[data-test=finished]');
	await expect(finished.locator('[data-finished]')).toHaveCount(1);
	const row = finished.locator('[data-finished="acme/api#expiry"]');
	await expect(row).toContainText('Landed');
	await expect(row).toContainText('Idle sessions expire after 30 minutes');
	await select(signed, 's1');
	await expect(signed.locator('[data-test=finished]')).toHaveCount(0);
	await select(signed, 'r1');
	await row.getByRole('link', { name: 'acme/api#expiry' }).click();
	const closed = signed.locator('[data-test=closed]');
	await expect(closed).toContainText('Closed by acme/api@api/review');
	await closed.getByRole('link', { name: 'acme/api@api/review' }).click();
	await signed.locator('[data-detail="r1"]').waitFor();
});

test('The user says what an issue is in one box, edits the drafted title, type, and slug, and opens it', async ({ signed, server }) => {
	const text = 'The login page loops back to itself after SSO on Safari.\nSeen twice today.';
	await signed.goto(url(server, '#issues'));
	await signed.locator('#open-issue').click();
	await expect(signed.locator('#issue-title')).toHaveCount(0);
	await expect(signed.locator('#issue-slug')).toHaveCount(0);
	await signed.locator('#issue-repo').selectOption('acme/api');
	await signed.locator('#issue-description').fill(text);
	await signed.getByRole('button', { name: 'Draft issue' }).click();

	// The drafted slug was taken in acme/api, so the draft came back with another.
	await expect(signed.locator('#issue-title')).toHaveValue('Login loops');
	await expect(signed.locator('#issue-type')).toHaveValue('bug');
	await expect(signed.locator('#issue-slug')).toHaveValue('login-loops');
	await expect(signed.locator('#issue-description')).toHaveValue(text);

	const open = signed.locator('#issue-dialog').getByRole('button', { name: 'Open issue', exact: true });
	await signed.locator('#issue-slug').fill('fix-login');
	await expect(signed.locator('#issue-slug-note')).toHaveText('acme/api#fix-login is taken. Choose another slug.');
	await expect(open).toBeDisabled();
	await signed.locator('#issue-slug').fill('Bad Slug');
	await expect(signed.locator('#issue-slug-note')).toContainText('A slug is 1 to 40 lowercase letters');
	await expect(open).toBeDisabled();
	await signed.locator('#issue-slug').fill('login-loops');
	await signed.locator('#issue-title').fill('x'.repeat(121));
	await expect(signed.locator('#issue-title-note')).toHaveText('A title is at most 120 characters.');
	await expect(open).toBeDisabled();
	await signed.locator('#issue-title').fill('Login loops');
	await expect(signed.locator('#issue-title-note')).toHaveCount(0);
	await signed.locator('#issue-type').selectOption('feature');
	await open.click();

	await signed.locator('[data-issue-detail="acme/api#login-loops"]').waitFor();
	await expect(signed.locator('[data-test=issue-type]')).toHaveText('Feature');
	const opened = server.bus.issue('acme/api#login-loops')!;
	expect([opened.title, opened.type, opened.description, opened.opened_by]).toEqual(['Login loops', 'feature', text, USER]);
});

test('Open issue is in the top bar on every view, its repo the selected agent\'s', async ({ signed }) => {
	await expect(signed.locator('[data-view=issues] #open-issue')).toHaveCount(0);
	await signed.locator('.topbar #open-issue').click();
	await expect(signed.locator('#issue-repo')).toHaveValue('');
	await signed.keyboard.press('Escape');
	await select(signed, 'r1');
	await signed.locator('.topbar #open-issue').click();
	await expect(signed.locator('#issue-repo')).toHaveValue('acme/api');
	await signed.keyboard.press('Escape');
	await signed.goto(signed.url().replace(/#.*$/, '') + '#issues');
	await signed.locator('[data-view=issues]').waitFor();
	await expect(signed.locator('[data-view=issues] #open-issue')).toHaveCount(0);
});

test('when no draft comes back, the user fills in the title and slug themselves', async ({ signed, server }) => {
	await signed.goto(url(server, '#issues'));
	await signed.locator('#open-issue').click();
	await signed.locator('#issue-repo').selectOption('acme/api');
	await signed.locator('#issue-description').fill('Haiku cannot say what this is.');
	await signed.getByRole('button', { name: 'Draft issue' }).click();
	await expect(signed.locator('#issue-note')).toHaveText("Couldn't draft it. Fill in the title and slug.");
	await expect(signed.locator('#issue-title')).toHaveValue('');
	await signed.locator('#issue-title').fill('Mystery');
	await signed.locator('#issue-slug').fill('mystery');
	await signed.locator('#issue-dialog').getByRole('button', { name: 'Open issue', exact: true }).click();
	await signed.locator('[data-issue-detail="acme/api#mystery"]').waitFor();
	expect(server.bus.issue('acme/api#mystery')!.type).toBe('task');
});

test('a Session shows the issues its slot holds', async ({ signed }) => {
	await select(signed, 'r1');
	await expect(signed.locator('[data-detail]')).toContainText('acme/api#fix-login');
});

test('the trash can cleans up a Session not landed with its worktree and branch unticked, and forgets it', async ({ signed, server }) => {
	await select(signed, 'r1');
	await signed.locator('[data-trash="r1"]').click();
	await expect(signed.locator('#cleanup-dialog dialog')).toHaveJSProperty('open', true);
	await expect(signed.locator('#cleanup-dialog .sd-dialog-title')).toHaveText('Clean up acme/api@api/review');
	const ticked = await signed.evaluate(() => [...document.querySelectorAll<HTMLInputElement>('[data-step]')].map((c) => [c.dataset.step, c.checked]));
	expect(ticked).toEqual([['stop', true], ['close', true], ['worktree', false], ['branch', false], ['forget', true]]);
	await expect(signed.locator('#cleanup-dialog [data-test=not-landed]')).toContainText('its stage is planning');
	await signed.locator('button[data-form=cleanup]').click();
	await expect(signed.locator('nav [data-session="r1"]')).toHaveCount(0);
	await expect(signed.locator('#cleanup-dialog dialog')).toHaveJSProperty('open', false);
	expect(server.bus.find({ id: 'r1' })).toBeNull();
	expect(server.bus.issue('acme/api#fix-login')!.holder).toBeNull();
	const told = server.bus.snapshot().messages.filter((m) => m.to === 'acme/web@api/review' && m.from === 'bus');
	expect(told[0].body.text).toContain('cleaned up the slot acme/api@api/review');
});

/** Hold Cleanup's stop step until the returned release is called, failing it with `why` when given. */
function holdStop(server: Server): (why?: string) => void {
	let release!: (why?: string) => void;
	const held = new Promise<string | undefined>((r) => (release = r));
	Object.assign(server.system.cleanup, {
		stop: async () => {
			const why = await held;
			if (why) throw new Error(why);
		}
	});
	return release;
}

test('the slot leaves the sidebar the moment Clean up starts, before its steps finish', async ({ signed, server }) => {
	const release = holdStop(server);
	await select(signed, 'r1');
	await signed.locator('[data-trash="r1"]').click();
	await expect(signed.locator('#cleanup-dialog dialog')).toHaveJSProperty('open', true);
	await signed.locator('button[data-form=cleanup]').click();
	await expect(signed.locator('nav [data-session="r1"]')).toHaveCount(0);
	expect(server.bus.find({ id: 'r1' })).not.toBeNull();
	expect(await signed.evaluate(() => location.hash)).toBe('');
	release();
	await expect.poll(() => server.bus.find({ id: 'r1' })).toBeNull();
});

test('a cleanup step that fails brings the slot back with where it stopped', async ({ signed, server }) => {
	const release = holdStop(server);
	await select(signed, 'r1');
	await signed.locator('[data-trash="r1"]').click();
	await expect(signed.locator('#cleanup-dialog dialog')).toHaveJSProperty('open', true);
	await signed.locator('button[data-form=cleanup]').click();
	await expect(signed.locator('nav [data-session="r1"]')).toHaveCount(0);
	release('pane is stuck');
	await expect(signed.locator('nav [data-session="r1"]')).toHaveCount(1);
	expect(server.bus.find({ id: 'r1' })!.status).toBe('cleanup stopped at Stop Claude: pane is stuck');
});

test('The user orders open issues with top, up, and down', async ({ signed, server }) => {
	for (const slug of ['first', 'second', 'third']) await server.system.issues.open(USER, slug, slug, '', 'acme/api');
	await signed.locator('#issues-link').click();
	const order = () => dataOf(signed, '[data-view=issues] [data-issue]', 'issue');
	await expect.poll(order).toEqual(['acme/api#first', 'acme/api#second', 'acme/api#third']);
	await signed.locator('[data-issue-move="acme/api#third"][data-move="top"]').click();
	await expect.poll(order).toEqual(['acme/api#third', 'acme/api#first', 'acme/api#second']);
	await signed.locator('[data-issue-move="acme/api#third"][data-move="down"]').click();
	await expect.poll(order).toEqual(['acme/api#first', 'acme/api#third', 'acme/api#second']);
	await signed.locator('[data-issue-move="acme/api#second"][data-move="up"]').click();
	await expect.poll(order).toEqual(['acme/api#first', 'acme/api#second', 'acme/api#third']);
	expect(server.system.issues.find('acme/api', 'open').map(addressOfIssue)).toEqual(['acme/api#first', 'acme/api#second', 'acme/api#third']);
});

test('the issue list offers Pass and Start on each open issue, and a passed one leaves the Open tab', async ({ signed, server }) => {
	await server.system.issues.open(USER, 'tidy', 'Tidy routes', '', 'acme/api', null, 'chore');
	await signed.locator('#issues-link').click();
	const list = signed.locator('[data-view=issues]');
	await expect(list.locator('[data-pass-issue="acme/api#fix-login"]')).toHaveCount(0);
	await expect(list.locator('[data-track-issue="acme/api#tidy"]')).toBeEnabled();
	await list.locator('[data-pass-issue="acme/api#tidy"]').click();
	await expect(signed.locator('#pass-dialog dialog')).toHaveJSProperty('open', true);
	await signed.locator('[data-slot="acme/api@old"]').check();
	await signed.locator('button[data-form=issue-pass]').click();
	await expect(signed.locator('#pass-dialog dialog')).toHaveJSProperty('open', false);
	await expect(list.locator('[data-issue="acme/api#tidy"]')).toHaveCount(0);
	await list.getByRole('tab', { name: /^Held/ }).click();
	await expect(list.locator('[data-issue="acme/api#tidy"]')).toContainText('Held by acme/api@old');
	await expect(list.locator('[data-pass-issue="acme/api#tidy"]')).toHaveCount(0);
});

test('Start track on an issue starts an agent on a new track in its repo, holding the issue', async ({ signed, server }) => {
	await server.system.issues.open(USER, 'loops', 'Login loops', 'After SSO on Safari.', 'acme/api', null, 'bug');
	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#loops')));
	await signed.locator('[data-track-issue="acme/api#loops"]').click();
	await expect(signed.locator('#track-dialog dialog')).toHaveJSProperty('open', true);
	await expect(signed.locator('#track-name')).toHaveValue('loops');
	await expect(signed.locator('#track-task')).toHaveValue(/^Work on the issue acme\/api#loops: Login loops\.\n\nAfter SSO on Safari\./);
	await signed.locator('#track-name').fill('fix/loops');
	// Hold the start's answer back: the agent just started is on the track by then, and must not read as a clash.
	let release!: () => void;
	const answered = new Promise<void>((r) => (release = r));
	await signed.route('**/act', async (route) => {
		if (route.request().postDataJSON().type !== 'start') return route.continue();
		const response = await route.fetch();
		await answered;
		await route.fulfill({ response });
	});
	await signed.locator('button[data-form=issue-track]').click();
	await expect(signed.locator('button[data-form=issue-track]')).toHaveAttribute('aria-busy', 'true');
	await expect.poll(() => server.bus.liveAt('acme/api@fix/loops')).toBeTruthy();
	await signed.waitForTimeout(2500);
	await expect(signed.locator('#track-name-note')).toHaveText('acme/api@fix/loops');
	release();
	await expect(signed.locator('[data-detail] [data-test=track]')).toHaveText('fix/loops');
	const agent = server.bus.liveAt('acme/api@fix/loops')!;
	expect([agent.parent, agent.repo]).toEqual([USER, 'acme/api']);
	expect(agent.task).toContain('You hold the issue acme/api#loops.');
	expect(server.bus.issue('acme/api#loops')!.holder).toBe('acme/api@fix/loops');
});

test('Group issues groups the free issues on demand, keeps the groups, and marks each grouped issue in its group\'s color', async ({ signed, server }) => {
	await server.system.issues.open(USER, 'sso-loop', 'SSO loops on Safari', 'The SSO callback drops the session cookie.', 'acme/api');
	await server.system.issues.open(USER, 'expiry', 'Sessions expire early', 'The session cookie expires an hour early.', 'acme/api');
	await server.system.issues.open(USER, 'csv', 'Export CSV', 'A download button.', 'acme/api');
	await signed.goto(url(server, '#issues'));
	await expect(signed.locator('[data-test=grouped-at]')).toHaveText('Not grouped yet.');
	await expect(signed.locator('[data-test=group]')).toHaveCount(0);
	await signed.locator('#group-issues').click();
	await expect(signed.locator('[data-test=grouped-at]')).toContainText('Grouped');
	const grouping = server.bus.grouping('acme/api')!;
	expect(grouping.groups).toEqual([{ issues: ['sso-loop', 'expiry'], why: 'All change the session cookie.' }]);
	expect(grouping.weighed).toEqual(expect.arrayContaining(['sso-loop', 'expiry', 'csv']));
	const row = (a: string) => signed.locator(`[data-issue="${a}"]`);
	await expect(row('acme/api#sso-loop').locator('[data-test=group]')).toContainText('Do with expiry: All change the session cookie.');
	await expect(row('acme/api#expiry').locator('[data-test=group]')).toContainText('Do with sso-loop');
	await expect(row('acme/api#csv').locator('[data-test=group]')).toHaveCount(0);
	const color = (a: string) => row(a).locator('[data-test=group-mark]').evaluate((e) => getComputedStyle(e).color);
	expect(await color('acme/api#sso-loop')).toBe(await color('acme/api#expiry'));
	expect(await color('acme/api#sso-loop')).not.toBe(await row('acme/api#csv').evaluate((e) => getComputedStyle(e).color));
});

test('Start track offers the issue\'s kept group, switched on, folds the rest, and the agent holds every one left on', async ({ signed, server }) => {
	await server.system.issues.open(USER, 'sso-loop', 'SSO loops on Safari', 'The SSO callback drops the session cookie.', 'acme/api');
	await server.system.issues.open(USER, 'expiry', 'Sessions expire early', 'The session cookie expires an hour early.', 'acme/api');
	await server.system.issues.open(USER, 'remember', 'Remember me', 'Keep the session cookie for 30 days.', 'acme/api');
	await server.system.issues.open(USER, 'csv', 'Export CSV', 'A download button.', 'acme/api');
	const batch = signed.locator('#track-dialog [data-test=track-batch]');
	const on = (a: string) => batch.locator(`[data-batch="${a}"] [role=switch]`);
	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#sso-loop')));
	await signed.locator('[data-track-issue="acme/api#sso-loop"]').click();
	await expect(batch).toContainText('not grouped yet');
	await expect(batch.locator('[data-batch="acme/api#expiry"]')).toHaveCount(0);
	await signed.keyboard.press('Escape');
	server.bus.putGrouping('acme/api', { at: new Date().toISOString(), weighed: ['sso-loop', 'expiry', 'remember', 'csv'],
		groups: [{ issues: ['sso-loop', 'expiry', 'remember'], why: 'All change the session cookie.' }] });
	await signed.reload();
	await signed.locator('[data-track-issue="acme/api#sso-loop"]').click();
	await expect(on('acme/api#expiry')).toHaveAttribute('aria-checked', 'true');
	await expect(on('acme/api#remember')).toHaveAttribute('aria-checked', 'true');
	await expect(batch).toContainText('All change the session cookie.');
	await expect(batch.locator('[data-batch="acme/api#csv"]')).toHaveCount(0);
	await expect(batch.locator('[data-batch="acme/api#fix-login"]')).toHaveCount(0);
	await batch.locator('[data-test=track-others]').click();
	await expect(on('acme/api#csv')).toHaveAttribute('aria-checked', 'false');
	await on('acme/api#csv').click();
	await on('acme/api#remember').click();
	await signed.locator('button[data-form=issue-track]').click();
	await expect.poll(() => server.bus.liveAt('acme/api@sso-loop')).toBeTruthy();
	expect(server.bus.issue('acme/api#expiry')!.holder).toBe('acme/api@sso-loop');
	expect(server.bus.issue('acme/api#remember')!.holder).toBeNull();
	expect(server.bus.issue('acme/api#csv')!.holder).toBe('acme/api@sso-loop');
	expect(server.bus.liveAt('acme/api@sso-loop')!.task).toContain('and with it the related issues acme/api#expiry,');
});

test('Start track says when the issue is newer than the last grouping', async ({ signed, server }) => {
	server.bus.putGrouping('acme/api', { at: new Date().toISOString(), weighed: [], groups: [] });
	await server.system.issues.open(USER, 'sso-loop', 'SSO loops on Safari', '', 'acme/api');
	await server.system.issues.open(USER, 'csv', 'Export CSV', '', 'acme/api');
	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#sso-loop')));
	await signed.locator('[data-track-issue="acme/api#sso-loop"]').click();
	await expect(signed.locator('#track-dialog [data-test=track-batch]')).toContainText('newer than the last grouping');
});

test('Start track while the throttle holds new work holds the issue for the slot at once, and says the start is held until it runs', async ({ signed, server, reading }) => {
	reading.memory = { available: 0.3, total: 8 };
	await server.system.throttle.step(reading, Date.now() - 5);
	await server.system.throttle.step(reading, Date.now());
	await server.system.issues.open(USER, 'loops', 'Login loops', '', 'acme/api', null, 'bug');
	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#loops')));
	await signed.locator('[data-track-issue="acme/api#loops"]').click();
	await expect(signed.locator('#track-name')).toHaveValue('loops');
	// Haiku's name for the track arrives on its own time; type over it only once it has.
	await expect(signed.locator('button[data-form=issue-track]')).toHaveText('Start track');
	await signed.locator('#track-name').fill('fix/loops');
	await signed.locator('button[data-form=issue-track]').click();
	await expect(signed.locator('#track-dialog dialog')).toHaveJSProperty('open', false);
	await expect(signed.locator('#note')).toContainText('The start is held:');
	await expect(signed.locator('[data-test=holder]')).toContainText('held by acme/api@fix/loops');
	expect(server.bus.liveAt('acme/api@fix/loops')).toBeNull();
	expect(server.bus.throttle().held.map((h) => h.body.issue)).toEqual(['acme/api#loops']);
	server.system.throttle.take(server.bus.throttle().held[0].id);
	await expect(signed.locator('#note')).toHaveText('');
});

test("Pass to slot offers only its repo's slots, gives it the issue, and tells it over the bus", async ({ signed, server }) => {
	await server.system.issues.open(USER, 'tidy', 'Tidy routes', '', 'acme/api', null, 'chore');
	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#tidy')));
	await signed.locator('[data-pass-issue="acme/api#tidy"]').click();
	await expect(signed.locator('#pass-dialog dialog')).toHaveJSProperty('open', true);
	expect(await dataOf(signed, '#pass-dialog [data-slot]', 'slot')).toEqual(['acme/api@api/review', 'acme/api@api/tests', 'acme/api@old', 'acme/api@planning']);
	await expect(signed.locator('#pass-dialog').getByRole('button', { name: 'Pass issue' })).toBeDisabled();
	await signed.locator('[data-slot="acme/api@old"]').check();
	await signed.locator('#pass-text').fill('Start with the users routes.');
	await signed.locator('button[data-form=issue-pass]').click();
	await expect(signed.locator('#pass-dialog dialog')).toHaveJSProperty('open', false);
	expect(server.bus.issue('acme/api#tidy')!.holder).toBe('acme/api@old');
	const told = server.bus.snapshot().messages.at(-1)!;
	expect([told.from, told.to, told.body.about]).toEqual([USER, 'acme/api@old', 'acme/api#tidy']);
	expect(told.body.text).toBe('You hold the issue acme/api#tidy now: Tidy routes.\n\nStart with the users routes.');
});

test('an issue whose holder has an agent running is not passed, and the dialog says why', async ({ signed, server }) => {
	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#fix-login')));
	await signed.locator('[data-pass-issue="acme/api#fix-login"]').click();
	await signed.locator('[data-slot="acme/api@planning"]').check();
	await signed.locator('button[data-form=issue-pass]').click();
	await expect(signed.locator('#issue-pass-note')).toContainText('has an agent running; ask it to hand the issue over');
	expect(server.bus.issue('acme/api#fix-login')!.holder).toBe('acme/api@api/review');
});

test("Start track names a distinctive track when the issue's slug is already one, and warns of joining an existing track", async ({ signed, server }) => {
	// "old" is already a track (acme/api@old), so the slug cannot simply be the track.
	await server.system.issues.open(USER, 'old', 'Old routes', 'Remove the v1 routes.', 'acme/api', null, 'chore');
	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#old')));
	await signed.locator('[data-track-issue="acme/api#old"]').click();
	await expect(signed.locator('#track-name')).toHaveValue('old-routes-cleanup');
	await expect(signed.locator('#track-name-note')).toHaveText('old is already a track, so this name was suggested.');
	await signed.locator('#track-name').fill('planning');
	await expect(signed.locator('#track-name-note')).toHaveText('planning is already a track in acme/api; starting here joins it.');
	await signed.locator('#track-name').fill('old-routes-cleanup');
	await signed.locator('button[data-form=issue-track]').click();
	await expect(signed.locator('[data-detail] [data-test=track]')).toHaveText('old-routes-cleanup');
	expect(server.bus.issue('acme/api#old')!.holder).toBe('acme/api@old-routes-cleanup');
});

test('the sidebar shows the console and its state while the setting keeps it, and never as a slot', async ({ signed, server }) => {
	await expect(signed.locator('[data-test=console]')).toHaveCount(0);
	server.bus.addSession({ id: 'c1', type: 'console', track: 'console', state: 'idle', cwd: '/c' });
	await expect(signed.locator('[data-test=console]')).toContainText('Console');
	await expect(signed.locator('[data-test=console] .sd-nav-badge')).toHaveText('idle');
	await expect(signed.locator('[data-test=console] [data-test=state]')).toHaveAttribute('data-state', 'idle');
	await expect(signed.locator('#sessions [data-session=c1]')).toHaveCount(0);
	server.system.config.change({ console: false });
	await expect(signed.locator('[data-test=console]')).toHaveCount(0);
});

test("the sidebar shows the machine's resources, each a row and a bar", async ({ signed, server, reading }) => {
	reading.memory = { available: 2, total: 8 };
	await server.resources.step();
	const meter = (name: string) => signed.locator(`[data-test=resources] [data-resource=${name}]`);
	await expect(signed.locator('[data-test=resources] .sd-side-label')).toHaveText('Resources');
	await expect(meter('memory')).toContainText('Memory2.0 GB free');
	await expect(meter('memory').getByRole('meter')).toHaveAttribute('aria-valuenow', '75');
	await expect(meter('swap')).toContainText('1.5 GB in use');
	await expect(meter('disk')).toContainText('120.0 GB free');
	await expect(meter('disk').getByRole('meter')).toHaveAttribute('aria-valuenow', '74');
	await expect(meter('load')).toContainText('3.2 on 8 cores');
	await expect(meter('load').getByRole('meter')).toHaveAttribute('aria-label', 'Load: 3.2 on 8 cores');
});

test('a banner on every view says what the throttle sees and does, and held work can be started at once', async ({ signed, server, reading }) => {
	reading.memory = { available: 0.3, total: 8 };
	reading.disk = { free: 20, total: 460 };
	await server.resources.step();
	await server.system.throttle.step(reading, Date.now() - 5);
	await server.system.throttle.step(reading, Date.now());
	expect(server.bus.throttle().level).toBe('hard');
	const banner = signed.locator('[data-test=banner]');
	await expect(banner.locator('[data-notice=hard]')).toContainText('Hard limit. Memory is nearly out (0.3 GB available).');
	await expect(banner.locator('[data-notice=hard]')).toContainText('Waiting on acme/web@pages-backups to stop at a safe point');
	await expect(banner.locator('[data-notice=disk]')).toContainText('Low disk. Disk is nearly full (20.0 GB free, 4%).');
	await expect(signed.locator('[data-test=level]')).toHaveText(' · Hard limit');
	await expect(signed.locator('[data-resource=memory] .mark')).toHaveCount(2);
	for (const hash of ['#issues', '#s=u1', '#i=' + encodeURIComponent('acme/api#fix-login')]) {
		await signed.evaluate((h) => (location.hash = h), hash);
		await expect(banner.locator('[data-notice=hard]')).toBeVisible();
	}
	await signed.evaluate(() => (location.hash = ''));
	await server.system.messaging.send(USER, 'start', { type: 'free', track: 'later', task: 'Later work', repo: 'acme/api' });
	const row = signed.locator('#held [data-held]');
	await expect(row).toContainText('start of free on later in acme/api · from user');
	await row.locator('[data-start-now]').click();
	await expect(signed.locator('#held')).toHaveCount(0);
	expect(server.bus.liveAt('acme/api@later')).not.toBeNull();
	await expect(banner.locator('[data-notice=hard]')).toContainText('New work is held (none waiting)');
});

test('a slot the throttle paused shows as paused, and the banner goes once all is clear', async ({ signed, server }) => {
	server.bus.updateSession('t1', { state: 'paused', ended: '2026-01-01T00:00:00+00:00' });
	await expect(signed.locator('a[href="#s=t1"] [data-test=state]')).toHaveAttribute('data-state', 'paused');
	await expect(signed.locator('[data-notice=recovering]')).toContainText('Bringing paused agents back one a minute: 1 left.');
	server.bus.updateSession('t1', { state: 'stopped' });
	await expect(signed.locator('[data-test=banner]')).toHaveCount(0);
});

test('a checkout left behind shows in the banner on every view, linking its repo, until it is current', async ({ signed, server }) => {
	const stuck = { at: '/dev/repos/acme/api', behind: 3, why: 'untracked files would be overwritten: tests/__pycache__/a.pyc', fix: 'Delete or move them.' };
	let current = false;
	server.system.repos.stale = (repo) => (repo === 'acme/api' && !current ? stuck : null);
	const line = signed.locator('[data-test=banner] [data-notice=checkout]');
	await expect(line).toContainText('acme/api checkout behind. Its main at /dev/repos/acme/api is 3 behind origin and was not fast-forwarded: untracked files would be overwritten: tests/__pycache__/a.pyc. Delete or move them. The bus retries every minute.');
	await signed.evaluate(() => (location.hash = '#issues'));
	await expect(line).toBeVisible();
	await line.getByRole('link').click();
	await expect(signed.locator('[data-repo-detail="acme/api"]')).toBeVisible();
	current = true;
	await expect(line).toHaveCount(0);
});

test('an agent waiting on the user shows on the overview and its own view, with its pane one click away, until it carries on', async ({ signed, server }) => {
	const herdr = server.system.herdr as FakeHerdr;
	herdr.panesNow = [pane('w1:p1', { workspace: 'w1', claudeSession: 'u1' })];
	await server.system.messaging.send('acme/web@pages-backups', 'ask', { kind: 'plan', text: 'Approve the backup plan?' });
	await expect(signed.locator('#asks [data-ask="acme/web@pages-backups"]')).toContainText('Plan to approve');
	await expect(signed.locator('#asks [data-ask="acme/web@pages-backups"]')).toContainText('Approve the backup plan?');
	await expect(signed.locator('nav [data-session="u1"] [data-test=state]')).toHaveAttribute('data-state', 'waiting');
	await signed.locator('#asks [data-open-pane="u1"]').click();
	await expect.poll(() => herdr.focused).toEqual(['w1:p1']);
	await select(signed, 'u1');
	await expect(signed.locator('[data-detail] [data-test=asks]')).toContainText('Waiting on you: Plan to approve.');
	await expect(signed.locator('[data-detail] [data-test=chip]')).toHaveText('waiting on you');
	await server.system.messaging.send('acme/web@pages-backups', 'status', { stage: 'building', text: 'building' });
	await expect(signed.locator('[data-detail] [data-test=asks]')).toHaveCount(0);
	await expect(signed.locator('#asks')).toHaveCount(0);
});

test('a plan ask links its plan, and Respond sends a comment, then approves the plan', async ({ signed, server }) => {
	const slot = 'acme/api@api/review';
	const link = 'https://claude.ai/artifact/plan-tests';
	server.system.issues.plan(slot, 'acme/api#fix-login', link, 'Phase 1: the tests', false);
	await server.system.messaging.send(slot, 'ask', { kind: 'plan', text: 'Approve the test plan?', about: 'acme/api#fix-login' });
	await expect(signed.locator(`#asks [data-ask="${slot}"] [data-plan-link]`)).toHaveAttribute('href', link);
	await select(signed, 'r1');
	const notice = signed.locator('[data-detail] [data-test=asks]');
	await expect(notice.locator('[data-plan-link]')).toHaveText('Phase 1: the tests');
	await notice.locator('[data-respond="r1"]').click();
	const dialog = signed.locator('#respond-dialog');
	await expect(dialog.locator('[data-test=respond-plan]')).toContainText('Phase 1: the tests · acme/api#fix-login');
	await expect(dialog.locator('button[type=submit]')).toBeDisabled();
	await dialog.locator('#response').fill('Cover the redirect too.');
	await dialog.locator('button[type=submit]').click();
	await expect.poll(() => server.bus.messages().some((m) => m.from === USER && m.to === slot && m.body.text === 'Cover the redirect too.' && m.body.about === 'acme/api#fix-login')).toBe(true);
	await expect(dialog.locator('dialog')).not.toBeVisible();
	await notice.locator('[data-respond="r1"]').click();
	await dialog.locator('#response').fill('Looks good.');
	await dialog.locator('[data-respond-approve]').click();
	await expect.poll(() => server.bus.issue('acme/api#fix-login')!.plans.find((p) => p.link === link)!.approved_at).not.toBeNull();
	expect(server.bus.messages().some((m) => m.from === USER && m.to === slot && m.body.text === 'Looks good.')).toBe(true);
});

test('an ask about no recorded plan has no Respond', async ({ signed, server }) => {
	await server.system.messaging.send('acme/web@pages-backups', 'ask', { kind: 'question', text: 'Keep the v1 routes?' });
	await expect(signed.locator('#asks [data-ask="acme/web@pages-backups"]')).toContainText('Keep the v1 routes?');
	await expect(signed.locator('#asks [data-respond]')).toHaveCount(0);
});

test("The user sets an agent's leash and keep open on its view, and the slot is told", async ({ signed, server }) => {
	await select(signed, 'r1');
	await expect(signed.locator('[data-detail] [data-leash]')).toHaveAttribute('data-leash', 'gated');
	await signed.locator('[data-detail] [data-set-leash=free]').click();
	await expect(signed.locator('[data-detail] [data-leash]')).toHaveAttribute('data-leash', 'free');
	expect(server.bus.session('r1').leash).toBe('free');
	await signed.locator('[data-detail] [data-keep-open-row] [role=switch]').click();
	await expect(signed.locator('[data-detail] [data-keep-open-row] [role=switch]')).toHaveAttribute('aria-checked', 'true');
	expect(server.bus.session('r1').keep_open).toBe(true);
	expect(server.bus.pending('acme/api@api/review').at(-1)?.body.text).toMatch(/Your leash is now free/);
});

test("The user gives a slot its lead on its view, the lead lists it, and clearing it hands it back", async ({ signed, server }) => {
	await select(signed, 'r2');
	await expect(signed.locator('[data-detail] [data-lead]')).toHaveAttribute('data-lead', '');
	await signed.locator('[data-detail] [data-set-lead]').selectOption('acme/api@api/review');
	await expect(signed.locator('[data-detail] [data-lead]')).toHaveAttribute('data-lead', 'acme/api@api/review');
	expect(server.bus.session('r2').lead).toBe('acme/api@api/review');
	expect((server.bus.pending('acme/web@api/review').at(-1)?.body.handlers as string[])[0]).toMatch(/^From the user: acme\/api@api\/review is now your lead/);
	await select(signed, 'r1');
	await expect(signed.locator('[data-detail] [data-test=followers]')).toContainText('acme/web@api/review');
	await select(signed, 'r2');
	await signed.locator('[data-detail] [data-set-lead]').selectOption('');
	await expect(signed.locator('[data-detail] [data-lead]')).toHaveAttribute('data-lead', '');
	expect(server.bus.session('r2').lead).toBeNull();
});

test('a slot that leads another on its track sits first under it, with a crown naming its followers', async ({ signed }) => {
	const order = () => dataOf(signed, '[data-track="api/review"] [data-session]', 'session');
	expect(await order()).toEqual(['r1', 'r2']);
	await expect(signed.locator('nav [data-test=leads]')).toHaveCount(0);
	await select(signed, 'r1');
	await signed.locator('[data-detail] [data-set-lead]').selectOption('acme/web@api/review');
	await expect.poll(order).toEqual(['r2', 'r1']);
	const crown = signed.locator('nav [data-session="r2"] [data-test=leads]');
	await expect(crown).toHaveAttribute('title', 'Leads acme/api@api/review');
	await expect(crown).toHaveAttribute('aria-label', 'Leads acme/api@api/review');
	await expect(signed.locator('nav [data-session="r1"] [data-test=leads]')).toHaveCount(0);
});

test('The user picks the leash and keep open when they start an agent', async ({ signed, server }) => {
	await signed.locator('#open-start').click();
	await signed.locator('#track').fill('loose/api');
	await signed.locator('#task').fill('tidy up');
	await signed.locator('#repo').selectOption('acme/api');
	await signed.locator('#leash').selectOption('free');
	await signed.getByRole('switch', { name: 'Keep it open after its work lands' }).click();
	await signed.locator('button[data-form=start]').click();
	await expect(signed.locator('[data-detail] [data-test=track]')).toHaveText('loose/api');
	expect(server.bus.liveAt('acme/api@loose/api')).toMatchObject({ leash: 'free', keep_open: true });
});

test('an agent gone quiet past the Idle warning is flagged on the overview', async ({ signed, server }) => {
	await server.system.messaging.send('acme/api@api/tests', 'read', {});
	server.bus.updateSession('t1', { idle_since: new Date(Date.now() - 30 * 60000).toISOString() });
	await expect(signed.locator('#asks [data-quiet="acme/api@api/tests"]')).toContainText('Gone quiet');
	await expect(signed.locator('nav [data-session="t1"] [data-test=state]')).toHaveAttribute('data-state', 'quiet');
});

test("an issue lists every plan by name with whether the user approved it, on the issue and its holder's view", async ({ signed, server }) => {
	const issue = 'acme/api#fix-login';
	await server.system.messaging.send('acme/api@api/review', 'issue_plan', { issue, link: 'https://claude.ai/artifact/p1', name: 'Phase 1: the redirect', approved: true });
	await server.system.messaging.send('acme/api@api/review', 'issue_plan', { issue, link: 'https://claude.ai/artifact/p2', name: 'Phase 2: the tests' });
	await signed.evaluate((i) => (location.hash = '#i=' + encodeURIComponent(i)), issue);
	const plans = signed.locator('[data-issue-detail] [data-test=plans] [data-plan]');
	await expect(plans.locator('[data-plan-link]')).toHaveText(['Phase 1: the redirect', 'Phase 2: the tests']);
	await expect(plans.nth(1).locator('[data-plan-link]')).toHaveAttribute('href', 'https://claude.ai/artifact/p2');
	await expect(plans.locator('[data-test=plan-state]')).toHaveText([/^approved/, 'not approved yet']);
	await expect(plans.nth(0).locator('[data-approve-plan]')).toHaveCount(0);
	await select(signed, 'r1');
	const held = signed.locator('[data-detail] [data-plan]');
	await expect(held.locator('[data-plan-link]')).toHaveText(['Phase 1: the redirect', 'Phase 2: the tests']);
	await expect(held.nth(1).locator('[data-approve-plan]')).toBeVisible();
});

test('Approve plan records the user\'s approval on the bus and tells the holder to check it', async ({ signed, server }) => {
	const issue = 'acme/api#fix-login';
	await server.system.messaging.send('acme/api@api/review', 'issue_plan', { issue, link: 'https://claude.ai/artifact/p2', name: 'Phase 2' });
	await signed.evaluate((i) => (location.hash = '#i=' + encodeURIComponent(i)), issue);
	await signed.locator('[data-issue-detail] [data-approve-plan="https://claude.ai/artifact/p2"]').click();
	await expect(signed.locator('[data-issue-detail] [data-test=plan-state]')).toHaveText(/^approved/);
	await expect(signed.locator('[data-issue-detail] [data-approve-plan]')).toHaveCount(0);
	expect(server.bus.issue(issue)!.plans[0].approved_at).not.toBeNull();
	expect(server.bus.pending('acme/api@api/review').find((m) => m.body.event === 'plan approved')?.body).toMatchObject({ event: 'plan approved', text: expect.stringMatching(/^Phase 2: .*The user approved it on their page/) });
});

/** A document published into fix-login by its holder, a page reading its context through doc.js and asking to comment, and a plan
 * linking to it. */
async function withDoc(server: Server, tmp: string): Promise<{ link: string; frame: string }> {
	const dir = join(tmp, 'doc-page');
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'index.html'), `<!doctype html><script src="/docs/doc.js"></script>
<h1>Store design</h1><div id="ctx"></div><div id="cookie"></div><button id="c">comment</button><button id="x">elsewhere</button><div id="out"></div>
<script>
document.getElementById('cookie').textContent = (() => { try { return 'cookie:' + document.cookie; } catch (e) { return 'no cookie'; } })();
fetch('plan.json').then((r) => r.json()).then((p) => document.querySelector('h1').dataset.gist = p.gist);
coordinator.on('change', (c) => (document.getElementById('ctx').textContent = [c.issue.title, c.issue.state, c.document.version, c.live].join('|')));
const out = (p) => p.then(() => (document.getElementById('out').textContent = 'sent'), (e) => (document.getElementById('out').textContent = 'no: ' + e.message));
document.getElementById('c').onclick = () => out(coordinator.act('issue_comment', { issue: 'acme/api#fix-login', text: 'From the plan' }));
document.getElementById('x').onclick = () => out(coordinator.act('issue_comment', { issue: 'acme/web#other', text: 'Elsewhere' }));
</script>`);
	writeFileSync(join(dir, 'plan.json'), JSON.stringify({ gist: 'kept' }));
	const issue = 'acme/api#fix-login';
	const published = (await server.system.messaging.send('acme/api@api/review', 'doc_publish', { issue, name: 'store-design', title: 'Store design', path: dir })) as { link: string };
	await server.system.messaging.send('acme/api@api/review', 'issue_plan', { issue, link: published.link, name: 'Phase 1: the store' });
	const record = server.system.docs.get({ issue, name: 'store-design' })!;
	return { link: published.link, frame: server.system.docs.frame(record) };
}

test("an issue lists its documents, and its plan opens its document framed under a live header, sandboxed", async ({ signed, server, tmp }) => {
	await withDoc(server, tmp);
	await signed.evaluate(() => (location.hash = '#i=' + encodeURIComponent('acme/api#fix-login')));
	const row = signed.locator('[data-issue-detail] [data-doc-row="acme/api#fix-login/store-design"]');
	await expect(row).toContainText('Store design');
	await expect(row).toContainText('store-design');
	await expect(row).toContainText('Plan');
	await signed.locator('[data-issue-detail] [data-plan-link]').click();
	await expect(signed).toHaveURL(/#d=acme%2Fapi%23fix-login%2Fstore-design$/);
	const view = signed.locator('[data-view=doc]');
	await expect(view.locator('h1.title')).toHaveText('Store design');
	await expect(view.locator('[data-test=doc-live]')).toHaveText('Live');
	await expect(view.locator('[data-test=doc-plan-state]')).toHaveText('Plan not approved yet');
	await expect(signed.locator('.crumbs')).toContainText('acme/api#fix-login');
	await expect(view.locator('iframe')).toHaveAttribute('sandbox', /allow-scripts/);
	await expect(view.locator('iframe')).not.toHaveAttribute('sandbox', /allow-same-origin/);
	const inside = signed.frameLocator('[data-view=doc] iframe');
	await expect(inside.locator('h1')).toHaveAttribute('data-gist', 'kept');
	await expect(inside.locator('#cookie')).toHaveText(/^(no cookie|cookie:)$/);
	await expect(inside.locator('#ctx')).toHaveText('Fix the login redirect|held|1|true');
	await view.locator('[data-approve-plan]').click();
	await expect(view.locator('[data-test=doc-plan-state]')).toHaveText('Plan approved');
	expect(server.bus.issue('acme/api#fix-login')!.plans[0]).toMatchObject({ approved_version: 1 });
});

test("a document's own link shows the same header and frame, paired; its files are read by its key alone, sandboxed", async ({ page, signed, server, tmp }) => {
	const { link, frame } = await withDoc(server, tmp);
	const path = new URL(link).pathname.slice(1);
	await signed.goto(url(server, path));
	await expect(signed.locator('[data-view=doc] h1.title')).toHaveText('Store design');
	await expect(signed.locator('[data-doc-open]')).toHaveCount(0);
	await expect(signed.frameLocator('[data-view=doc] iframe').locator('#ctx')).toHaveText('Fix the login redirect|held|1|true');
	await signed.locator('[data-view=doc] a', { hasText: 'acme/api#fix-login' }).click();
	await expect(signed.locator('[data-issue-detail]')).toBeVisible();

	const other = await page.context().browser()!.newContext();
	try {
		const stranger = await other.newPage();
		await stranger.goto(url(server, path));
		await expect(stranger).toHaveURL(/\/pair$/);
		const file = await stranger.request.get(url(server, frame.slice(1).replace('index.html', 'plan.json')));
		expect(file.status()).toBe(200);
		expect(file.headers()['content-security-policy']).toMatch(/^sandbox allow-scripts/);
		expect(await file.json()).toEqual({ gist: 'kept' });
		// A version is replaced in place until its work lands, so its files are asked for again each time, 304 while unchanged.
		const planUrl = url(server, frame.slice(1).replace('index.html', 'plan.json'));
		const etag = file.headers()['etag'];
		expect(file.headers()['cache-control']).toBe('private, no-cache');
		expect((await stranger.request.get(planUrl, { headers: { 'If-None-Match': etag } })).status()).toBe(304);
		await new Promise((ok) => setTimeout(ok, 20));
		writeFileSync(join(tmp, 'doc-page', 'plan.json'), JSON.stringify({ gist: 'revised' }));
		await server.system.messaging.send('acme/api@api/review', 'doc_publish', { issue: 'acme/api#fix-login', name: 'store-design', title: 'Store design', path: join(tmp, 'doc-page') });
		const again = await stranger.request.get(planUrl, { headers: { 'If-None-Match': etag } });
		expect(again.status()).toBe(200);
		expect(await again.json()).toEqual({ gist: 'revised' });
		expect((await stranger.request.get(url(server, frame.slice(1).replace(/\/f\/[^/]+\//, '/f/wrong/') .replace('index.html', 'plan.json')))).status()).toBe(404);
		expect((await stranger.request.get(url(server, 'docs/doc.js'))).headers()['content-type']).toMatch(/javascript/);
	} finally {
		await other.close();
	}
});

test('a document asks to act through doc.js, and it is sent as the user only once they confirm, only on its own issue', async ({ signed, server, tmp }) => {
	await withDoc(server, tmp);
	await signed.evaluate(() => (location.hash = '#d=' + encodeURIComponent('acme/api#fix-login/store-design')));
	const inside = signed.frameLocator('[data-view=doc] iframe');
	await expect(inside.locator('#ctx')).toContainText('Fix the login redirect');

	await inside.locator('#x').click();
	await expect(inside.locator('#out')).toHaveText('no: a document acts only on its own issue, acme/api#fix-login');

	await inside.locator('#c').click();
	await expect(signed.locator('[data-test=doc-ask-type]')).toHaveText('issue_comment');
	await expect(signed.locator('[data-test=doc-ask-body]')).toContainText('From the plan');
	await signed.locator('[data-close="doc-ask"]').click();
	await expect(inside.locator('#out')).toHaveText('no: the user declined');
	expect(server.bus.issue('acme/api#fix-login')!.comments).toEqual([]);

	await inside.locator('#c').click();
	await signed.locator('[data-form="doc-ask-form"]').click();
	await expect(inside.locator('#out')).toHaveText('sent');
	expect(server.bus.issue('acme/api#fix-login')!.comments).toMatchObject([{ by: USER, text: 'From the plan' }]);
});

/** Republish a document's folder, a second on, since a version's time is kept to the second. */
async function republish(server: Server, dir: string, name = 'store-design'): Promise<void> {
	await new Promise((ok) => setTimeout(ok, 1100));
	await server.system.messaging.send('acme/api@api/review', 'doc_publish', { issue: 'acme/api#fix-login', name, title: 'Store design', path: dir });
}

test('a republished document reloads in its open frame, on the issue view and in its own tab, under the same link', async ({ signed, server, tmp }) => {
	const { link } = await withDoc(server, tmp);
	await signed.evaluate(() => (location.hash = '#d=' + encodeURIComponent('acme/api#fix-login/store-design')));
	const inside = signed.frameLocator('[data-view=doc] iframe');
	await expect(inside.locator('h1')).toHaveAttribute('data-gist', 'kept');
	const src = await signed.locator('[data-view=doc] iframe').getAttribute('src');
	writeFileSync(join(tmp, 'doc-page', 'plan.json'), JSON.stringify({ gist: 'revised' }));
	await republish(server, join(tmp, 'doc-page'));
	await expect(inside.locator('h1')).toHaveAttribute('data-gist', 'revised');
	expect(await signed.locator('[data-view=doc] iframe').getAttribute('src')).toBe(src);

	await signed.goto(url(server, new URL(link).pathname.slice(1)));
	const tab = signed.frameLocator('[data-view=doc] iframe');
	await expect(tab.locator('h1')).toHaveAttribute('data-gist', 'revised');
	writeFileSync(join(tmp, 'doc-page', 'plan.json'), JSON.stringify({ gist: 'again' }));
	await republish(server, join(tmp, 'doc-page'));
	await expect(tab.locator('h1')).toHaveAttribute('data-gist', 'again');
});

test('a republished plan reloads where its reader left it', async ({ signed, server, tmp }) => {
	const dir = join(tmp, 'plan-page');
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'index.html'), readFileSync('skills/default/skills/plan-page/assets/index.html'));
	const plan = (title: string) => ({
		title,
		gist: 'A long plan.',
		sections: Array.from({ length: 30 }, (_, n) => ({ title: `Part ${n}`, summary: 'One part.', lines: Array.from({ length: 5 }, (_, k) => ({ label: `Line ${k}`, text: 'Words that fill the page.' })) }))
	});
	writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan('First')));
	await server.system.messaging.send('acme/api@api/review', 'doc_publish', { issue: 'acme/api#fix-login', name: 'long-plan', title: 'Long plan', path: dir });
	await signed.evaluate(() => (location.hash = '#d=' + encodeURIComponent('acme/api#fix-login/long-plan')));
	const inside = signed.frameLocator('[data-view=doc] iframe');
	await expect(inside.locator('#title')).toHaveText('First');
	await inside.locator('body').evaluate(() => scrollTo(0, 1500));
	await expect.poll(() => inside.locator('body').evaluate(() => scrollY)).toBe(1500);
	writeFileSync(join(dir, 'plan.json'), JSON.stringify(plan('Second')));
	await republish(server, dir, 'long-plan');
	await expect(inside.locator('#title')).toHaveText('Second');
	await expect.poll(() => inside.locator('body').evaluate(() => Math.abs(scrollY - 1500) <= 1)).toBe(true);
});

const git = (path: string, ...args: string[]) => execFileSync('git', ['-C', path, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);

test('the Repos view lists every repo the bus keeps, with its default branch and what works in it', async ({ signed, server }) => {
	await signed.locator('#repos-link').click();
	await expect(signed.locator('#repos-link')).toHaveAttribute('aria-current', 'page');
	await expect(signed.locator('#repo-count')).toHaveText('1');
	const row = signed.locator('[data-repo-row="acme/api"]');
	await expect(row.locator('[data-test=default-branch]')).toHaveText('main');
	await expect(row).toContainText(join(devRoot(server.system.config.developmentPath().replace(/\/Development$/, '')), 'repos', 'acme', 'api'));
	await expect(row.locator('[data-test=counts]')).toHaveText(/3 live\s*4 slots\s*1 open or held issue$/);
	await expect(signed.locator('[data-org]')).toHaveCount(1);
});

test("a repo's terminal button, on its row and its page, opens a shell on its checkout in Herdr, and says why when Herdr refuses", async ({ signed, server }) => {
	const herdr = server.system.herdr as FakeHerdr;
	const checkout = server.system.repos.checkout('acme/api');
	await signed.locator('#repos-link').click();
	await signed.locator('[data-repo-terminal="acme/api"]').click();
	await expect.poll(() => herdr.terminals).toEqual([[checkout, 'acme/api']]);
	await signed.locator('[data-repo-row="acme/api"] a').click();
	await signed.locator('#repo-terminal').click();
	await expect.poll(() => herdr.terminals.length).toBe(2);
	herdr.terminalRefusal = "pane.focus: no such pane";
	await signed.locator('#repo-terminal').click();
	await expect(signed.locator('#note')).toContainText('Herdr could not open a terminal on acme/api: pane.focus: no such pane');
	expect(herdr.terminals.length).toBe(2);
});

test("a repo's GitHub button, on its row and its page, draws GitHub's mark and opens the repo on GitHub in a new tab", async ({ signed }) => {
	await signed.context().route('https://github.com/**', (r) => r.fulfill({ body: 'github' }));
	const opened = async (button: string) => {
		const [tab] = await Promise.all([signed.context().waitForEvent('page'), signed.locator(button).click()]);
		const link = tab.url();
		await tab.close();
		return link;
	};
	await signed.locator('#repos-link').click();
	await expect(signed.locator('[data-repo-github="acme/api"] svg path')).toHaveAttribute('fill', 'currentColor');
	expect(await opened('[data-repo-github="acme/api"]')).toBe('https://github.com/acme/api');
	await signed.locator('[data-repo-row="acme/api"] a').click();
	await expect(signed.locator('#repo-github svg path')).toHaveAttribute('fill', 'currentColor');
	expect(await opened('#repo-github')).toBe('https://github.com/acme/api');
});

test("a repo's settings button on its row opens its Settings view", async ({ signed }) => {
	await signed.locator('#repos-link').click();
	await signed.locator('[data-repo-settings-link="acme/api"]').click();
	await expect(signed.locator('[data-repo-settings="acme/api"]')).toBeVisible();
});

test("a repo's page shows its open issues, then its branches joined to slots, then worktrees outside the layout", async ({ signed, server }) => {
	const checkout = server.system.repos.checkout('acme/api');
	git(checkout, 'branch', 'api/review');
	git(checkout, 'branch', 'spike');
	git(checkout, 'worktree', 'add', '-q', '--detach', join(server.system.config.developmentPath(), '..', 'stray'));
	await signed.locator('#repos-link').click();
	await signed.locator('[data-repo-row="acme/api"] a').click();
	const page = signed.locator('[data-repo-detail="acme/api"]');
	await expect(signed.locator('.crumbs .here')).toHaveText('acme/api');
	await expect(page.locator('[data-test=repo-default]')).toHaveText('main');
	await expect(page.locator('[data-repo-issue="acme/api#fix-login"]')).toContainText('Held by acme/api@api/review');
	await expect(page.locator('[data-repo-issue="acme/api#fix-login"] [data-test=issue-state]')).toHaveText('Held');
	expect(await page.locator('[data-test=repo-issues], [data-test=branches], [data-test=unknown-worktrees]').evaluateAll((e) => e.map((x) => (x as HTMLElement).dataset.test)))
		.toEqual(['repo-issues', 'branches', 'unknown-worktrees']);
	expect(await dataOf(signed, '[data-branch]', 'branch')).toEqual(['main', 'api/review', 'spike']);
	await expect(page.locator('[data-branch=main] [data-test=default]')).toHaveText('Default');
	await expect(page.locator('[data-branch=main] [data-test=worktree]')).toContainText(checkout);
	const review = page.locator('[data-branch="api/review"]');
	await expect(review.locator('[data-test=branch-slot]')).toHaveText('acme/api@api/review');
	await expect(review.locator('[data-test=branch-state]')).toHaveText('working');
	await expect(review.locator('[data-test=branch-stage]')).toHaveText('planning');
	await expect(review.locator('[data-test=holds]')).toHaveText('Holds acme/api#fix-login');
	await expect(review.locator('[data-test=ahead-behind]')).toHaveText('0 ahead, 0 behind main');
	await expect(review).toContainText('No worktree');
	await expect(page.locator('[data-branch=spike] [data-test=no-slot]')).toHaveText('No slot');
	await expect(page.locator('[data-unknown-worktree]')).toContainText('Detached at');
	await expect(page.locator('#forget-repo')).toBeDisabled();
	git(checkout, 'branch', 'later');
	await page.locator('#refresh-repo').click();
	await expect(page.locator('[data-branch=later]')).toBeVisible();
	await signed.locator('#open-issue').click();
	await expect(signed.locator('#issue-repo')).toHaveValue('acme/api');
});

test('Add repo corrects a GitHub URL to org/repo and waits until it names one, then keeps the repo', async ({ signed, server }) => {
	clone(join(server.system.config.developmentPath(), 'repos', 'acme', 'web'));
	await signed.goto(url(server, '#repos'));
	await signed.locator('#open-repo').click();
	const input = signed.locator('#new-repo');
	const add = signed.locator('button[data-form=add-repo]');
	await expect(add).toBeDisabled();
	await input.fill('https://github.com/acme');
	await expect(signed.locator('#new-repo-note')).toHaveText('Name a repo: org/repo, or a GitHub URL to one.');
	await expect(add).toBeDisabled();
	await input.fill('git@github.com:acme/api.git');
	await expect(input).toHaveValue('acme/api');
	await expect(signed.locator('#new-repo-note')).toHaveText('acme/api is already kept.');
	await expect(add).toBeDisabled();
	await input.fill('https://github.com/acme/web/pull/12');
	await expect(input).toHaveValue('acme/web');
	await expect(signed.locator('#new-repo-note')).toHaveText('Corrected from https://github.com/acme/web/pull/12.');
	await expect(add).toBeEnabled();
	await add.click();
	await expect(signed.locator('[data-repo-detail="acme/web"]')).toBeVisible();
	expect(server.bus.repo('acme/web')).toMatchObject({ added_by: USER, imported: false, default_branch: 'main' });
	await expect(signed.locator('#repo-count')).toHaveText('2');
	await signed.locator('#open-start').click();
	expect(await signed.locator('#repo option').allTextContents()).toEqual(['Choose a repo', 'acme/api', 'acme/web']);
});

test('a repo with nothing working in it can be forgotten from its page, leaving its files', async ({ signed, server }) => {
	const path = clone(join(server.system.config.developmentPath(), 'repos', 'acme', 'docs'));
	await server.system.repos.add(USER, 'acme/docs');
	await signed.goto(url(server, '#r=' + encodeURIComponent('acme/docs')));
	await signed.locator('#forget-repo').click();
	await signed.locator('#forget-repo-dialog button[type=submit]').click();
	await expect(signed.locator('[data-view=repos]')).toBeVisible();
	await expect(signed.locator('[data-repo-row="acme/docs"]')).toHaveCount(0);
	expect(server.bus.repo('acme/docs')).toBeNull();
	git(path, 'rev-parse', 'HEAD');
});

test("a slot's page shows its latest Landing: its state, link, reason, and commits", async ({ signed, server }) => {
	server.bus.putLanding({
		slot: 'acme/api@api/review', repo: 'acme/api', branch: 'api/review', method: 'pr', title: 'Fix the redirect', state: 'refused',
		reason: 'api/review is not on the latest origin/main: rebase onto it', commits: ['3f2a91c fix(auth): stop the loop']
	});
	await select(signed, 'r1');
	const panel = signed.locator('[data-test=landing]');
	await expect(panel.locator('[data-test=landing-state]')).toHaveText('Refused');
	await expect(panel).toContainText('Fix the redirect');
	await expect(panel).toContainText('By pull request');
	await expect(panel.locator('[data-test=landing-reason]')).toHaveText('api/review is not on the latest origin/main: rebase onto it');
	await expect(panel).toContainText('3f2a91c fix(auth): stop the loop');
	server.bus.putLanding({ ...server.bus.landing('acme/api@api/review')!, state: 'pr_open', reason: null, link: 'https://github.com/acme/api/pull/7' });
	await expect(panel.locator('[data-test=landing-state]')).toHaveText('PR open');
	await expect(panel.locator('[data-test=landing-link]')).toHaveAttribute('href', 'https://github.com/acme/api/pull/7');
	await select(signed, 't1');
	await expect(signed.locator('[data-test=landing]')).toHaveCount(0);
});

test("a repo's page lists its landings 20 at a time, newest first, each opening to what was built and its challenges", async ({ signed, server }) => {
	for (let n = 1; n <= 25; n++)
		server.system.landings.changes.add({
			repo: 'acme/api', slot: 'acme/api@api/review', title: `Landing ${n}`, summary: `Summary ${n}`, built: `Built ${n}`, challenges: n === 25 ? 'The rebase moved it.' : '',
			about: 'acme/api#fix-login', method: 'pr', link: `https://github.com/acme/api/pull/${n}`, pr: n, commit: null, commits: 2, revised: n === 25, at: new Date().toISOString()
		});
	await signed.evaluate(() => (location.hash = '#r=acme%2Fapi'));
	const panel = signed.locator('[data-test=changes]');
	await expect(panel.locator('[data-change]')).toHaveCount(20);
	const newest = panel.locator('[data-change="25"]');
	await expect(newest).toContainText('Landing 25');
	await expect(newest).toContainText('Summary 25');
	await expect(newest.locator('[data-test=change-link]')).toHaveAttribute('href', 'https://github.com/acme/api/pull/25');
	await expect(newest.locator('[data-test=revised]')).toHaveText('Revised after rebase');
	await expect(newest.locator('[data-test=change-body]')).toHaveCount(0);
	await newest.locator('.change-toggle').click();
	await expect(newest.locator('[data-test=change-body]')).toContainText('Built 25');
	await expect(newest.locator('[data-test=change-body]')).toContainText('The rebase moved it.');
	await expect(panel.locator('[data-change="1"] [data-test=change-body]')).toHaveCount(0);
	await panel.locator('#changes-older').click();
	await expect(panel.locator('[data-change]')).toHaveCount(25);
	await expect(panel.locator('#changes-older')).toHaveCount(0);
});

test("a landed slot shows its one-line summary and links to its landing on the repo's page, opened", async ({ signed, server }) => {
	for (let n = 1; n <= 25; n++)
		server.system.landings.changes.add({
			repo: 'acme/api', slot: 'acme/api@api/review', title: `Landing ${n}`, summary: `Summary ${n}`, built: `Built ${n}`, challenges: '',
			about: null, method: 'push', link: `https://github.com/acme/api/commit/${n}`, pr: null, commit: `abcdef${n}`, commits: 1, revised: false, at: new Date().toISOString()
		});
	server.bus.putLanding({
		slot: 'acme/api@api/review', repo: 'acme/api', branch: 'api/review', method: 'push', title: 'Landing 3', summary: 'Summary 3', state: 'landed', change: 3,
		link: 'https://github.com/acme/api/commit/abcdef3', commits: ['abcdef3 fix']
	});
	await select(signed, 'r1');
	const landing = signed.locator('[data-test=landing]');
	await expect(landing.locator('[data-test=landing-summary]')).toHaveText('Summary 3');
	await landing.locator('[data-test=landing-change]').click();
	const opened = signed.locator('[data-change="3"]');
	await expect(opened.locator('[data-test=change-body]')).toContainText('Built 3');
	await expect(signed.locator('[data-test=changes] [data-change]')).toHaveCount(25);
});

test("a slot's page lists its Work PRs, newest first, apart from its Landing, and an ask for one reads as a PR to open", async ({ signed, server }) => {
	const slot = 'acme/api@api/review';
	server.bus.putWorkPr({ slot, repo: 'acme/api', head: 'api/review', base: 'main', title: 'Preview the fix', about: 'acme/api#fix-login', number: 41,
		link: 'https://github.com/acme/api/pull/41', account: 'acme-bot', state: 'closed' });
	server.bus.putWorkPr({ slot, repo: 'acme/infra', head: 'bootstrap', base: 'main', title: 'Bootstrap the deploy', number: 12, link: 'https://github.com/acme/infra/pull/12', account: 'acme-bot' });
	await server.system.messaging.send(slot, 'ask', { kind: 'pr', text: 'Open a preview PR?', about: 'acme/api#fix-login' });
	await select(signed, 'r1');
	const prs = signed.locator('[data-test=work-prs] [data-test=work-pr]');
	await expect(prs).toHaveCount(2);
	await expect(prs.nth(0)).toContainText('Opened');
	await expect(prs.nth(0)).toContainText('Bootstrap the deploy');
	await expect(prs.nth(0)).toContainText('acme/infra: bootstrap into main');
	await expect(prs.nth(0).locator('a')).toHaveAttribute('href', 'https://github.com/acme/infra/pull/12');
	await expect(prs.nth(1)).toContainText('Closed');
	await expect(prs.nth(1)).toContainText('acme/api#fix-login');
	await expect(signed.locator('[data-test=landing]')).toHaveCount(0);
	await expect(signed.locator('[data-test=asks]')).toContainText('Waiting on you: PR to open.');
	await select(signed, 't1');
	await expect(signed.locator('[data-test=work-prs]')).toHaveCount(0);
});

test("a repo's Settings view sets how its agents' work lands, shown on its page", async ({ signed, server }) => {
	await signed.goto(url(server, '#r=' + encodeURIComponent('acme/api')));
	const landing = signed.locator('[data-repo-detail="acme/api"] [data-test=repo-landing] a');
	await expect(landing).toHaveAttribute('data-landing', 'none');
	await expect(landing).toHaveText('Not chosen');
	await signed.locator('#repo-settings').click();
	await expect(signed).toHaveURL(/#rs=acme%2Fapi$/);
	const view = signed.locator('[data-repo-settings="acme/api"]');
	await expect(signed.locator('.crumbs')).toContainText('acme/api');
	const method = view.getByLabel('Landing Method', { exact: true });
	await expect(method).toHaveValue('');
	await method.selectOption('pr');
	await expect.poll(() => server.bus.repo('acme/api')!.settings.landing).toBe('pr');
	await expect(view.locator('.sd-field-error')).toHaveCount(0);
	await signed.goto(url(server, '#r=' + encodeURIComponent('acme/api')));
	await expect(landing).toHaveAttribute('data-landing', 'pr');
	await expect(landing).toHaveText('Pull request');
	await landing.click();
	await expect(method).toHaveValue('pr');
	await method.selectOption('');
	await expect.poll(() => server.bus.repo('acme/api')!.settings.landing).toBeNull();
});

test("a repo's Landing Scripts are typed on its Settings view, saved once typing pauses, and shown on its page", async ({ signed, server }) => {
	await signed.goto(url(server, '#rs=' + encodeURIComponent('acme/api')));
	const view = signed.locator('[data-repo-settings="acme/api"]');
	await view.getByRole('button', { name: 'Landing scripts' }).click();
	const pre = view.getByLabel('Before landing', { exact: true });
	let saves = 0;
	signed.on('request', (r) => void (r.method() === 'POST' && r.postData()?.includes('pre_land') && saves++));
	await expect(pre).toHaveValue('');
	await expect(pre).toHaveAttribute('placeholder', 'scripts/before-landing.mjs');
	await pre.pressSequentially('scripts/test.mjs');
	await expect.poll(() => server.bus.repo('acme/api')!.settings.pre_land).toBe('scripts/test.mjs');
	expect(saves).toBe(1);
	await view.getByLabel('During landing', { exact: true }).fill('scripts/during.mjs');
	await expect.poll(() => server.bus.repo('acme/api')!.settings.during_land).toBe('scripts/during.mjs');
	await view.getByLabel('After landing', { exact: true }).fill('scripts/deploy.mjs');
	await expect.poll(() => server.bus.repo('acme/api')!.settings.post_land).toBe('scripts/deploy.mjs');
	await signed.goto(url(server, '#r=' + encodeURIComponent('acme/api')));
	await expect(signed.locator('[data-test=repo-pre-land]')).toContainText('scripts/test.mjs');
	await expect(signed.locator('[data-test=repo-during-land]')).toContainText('scripts/during.mjs, every 2 min');
	await expect(signed.locator('[data-test=repo-post-land]')).toContainText('scripts/deploy.mjs');
	await signed.goto(url(server, '#rs=' + encodeURIComponent('acme/api')));
	await view.getByRole('button', { name: 'Landing scripts' }).click();
	await pre.fill('');
	await expect.poll(() => server.bus.repo('acme/api')!.settings.pre_land).toBeNull();
});

test("a slot shows its Badges after its Stage, its Properties after the fixed ones with a link where one is set, and During landing's last run", async ({ signed, server }) => {
	const slot = 'acme/api@fix';
	server.bus.addSession({ id: 'p1', repo: 'acme/api', track: 'fix', type: 'free', state: 'idle' });
	const JIRA = 'https://acme.atlassian.net/browse/WEB-142';
	await server.system.messaging.send(USER, 'slot_property', { slot, name: 'Jira ticket', value: 'WEB-142', link: JIRA });
	await server.system.messaging.send(USER, 'slot_property', { slot, name: 'QA', value: 'Waiting on staging' });
	await server.system.messaging.send(USER, 'slot_badge', { slot, name: 'ticket', label: 'Ticket in review', tone: 'warning' });
	server.bus.putLanding({ slot, repo: 'acme/api', branch: 'fix', method: 'pr', title: 'Fix', state: 'pr_open', link: 'https://github.com/acme/api/pull/9', pr: 9,
		during: { at: new Date().toISOString(), ok: true, note: 'WEB-142 is In Review' } });
	await signed.goto(url(server, '#s=p1'));
	await expect(signed.locator('[data-slot-badge=ticket]')).toHaveText('Ticket in review');
	const ticket = signed.locator('[data-test="property-Jira ticket"] a');
	await expect(ticket).toHaveText('WEB-142');
	await expect(ticket).toHaveAttribute('href', JIRA);
	await expect(ticket).toHaveAttribute('target', '_blank');
	await expect(signed.locator('[data-test="property-QA"]')).toHaveText('Waiting on staging');
	await expect(signed.locator('[data-test=landing-during]')).toContainText('finished, WEB-142 is In Review');
	await server.system.messaging.send(USER, 'slot_badge', { slot, name: 'ticket', label: 'Ticket approved', tone: 'success' });
	await expect(signed.locator('[data-slot-badge=ticket]')).toHaveText('Ticket approved');
});

test("a repo's Secrets button opens its own Secrets view, apart from its Settings, read only then, and written only on Save", async ({ signed, server }) => {
	const path = (await server.system.repos.known('acme/api')).path;
	writeFileSync(join(path, '.gitignore'), '.env.secrets\n');
	writeFileSync(join(path, '.env.secrets'), '# local\nSTRIPE_KEY=sk_live_example\nSENTRY_DSN=\n');
	writeFileSync(join(path, 'secrets.tmpl'), 'STRIPE_KEY=\nSENTRY_DSN=\nOPENROUTER_API_KEY=\n');
	const reads: string[] = [];
	signed.on('request', (r) => void (r.url().endsWith('/secrets') && reads.push(r.postData() ?? '')));
	await signed.goto(url(server, '#rs=' + encodeURIComponent('acme/api')));
	const settings = signed.locator('[data-repo-settings="acme/api"]');
	await expect(settings.getByRole('button', { name: 'Work' })).toBeVisible();
	await expect(settings.getByRole('button', { name: 'Secrets' })).toHaveCount(0);
	await signed.goto(url(server, '#r=' + encodeURIComponent('acme/api')));
	await expect(signed.locator('#repo-secrets')).toBeVisible();
	expect(reads).toEqual([]);
	const state = await (await signed.request.get(url(server, 'state.json'))).text();
	expect(state).toContain('OPENROUTER_API_KEY');
	expect(state).not.toContain('sk_live_example');
	await signed.locator('#repo-secrets').click();
	const view = signed.locator('[data-secrets-of="acme/api"]');
	await expect(signed.locator('span.here', { hasText: 'Secrets' })).toBeVisible();
	await expect(view.locator('.sd-token code').first()).toHaveText(/a9F2$/);
	await expect(view.locator('.sd-token code').first()).not.toHaveText(/51HfQ2nE8x/);
	expect(reads).toEqual([JSON.stringify({ repo: 'acme/api' })]);
	await view.getByRole('button', { name: 'Edit SENTRY_DSN' }).click();
	await view.locator('.sd-input-masked').fill('https://k3y9@o1.ingest.sentry.io/42');
	await signed.waitForTimeout(1000);
	expect(readFileSync(join(path, '.env.secrets'), 'utf8')).toContain('SENTRY_DSN=\n');
	await view.getByRole('button', { name: 'Edit OPENROUTER_API_KEY' }).click();
	await view.locator('.sd-input-masked').last().fill('sk-or-v1-abc');
	await expect(view.getByText('2 unsaved changes')).toBeVisible();
	await view.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(view.locator('#secrets-note')).toHaveText('SENTRY_DSN, OPENROUTER_API_KEY saved to .env.secrets.');
	expect(readFileSync(join(path, '.env.secrets'), 'utf8')).toBe(
		"# local\nSTRIPE_KEY=sk_live_example\nSENTRY_DSN=https://k3y9@o1.ingest.sentry.io/42\nOPENROUTER_API_KEY=sk-or-v1-abc\n"
	);
	expect(JSON.stringify(server.bus.messages())).not.toContain('sk-or-v1-abc');
	writeFileSync(join(path, '.gitignore'), '');
	await view.getByRole('button', { name: 'Edit STRIPE_KEY' }).click();
	await view.locator('.sd-input-masked').fill('sk_test_new');
	await view.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(view.getByText(/not gitignored/)).toBeVisible();
	expect(readFileSync(join(path, '.env.secrets'), 'utf8')).toContain('STRIPE_KEY=sk_live_example');
});

test("a slot's Secrets button opens its worktree's own .env.secrets, read only then, and written only on Save", async ({ signed, server }) => {
	const main = (await server.system.repos.known('acme/api')).path;
	const tree = Repos.worktree(server.system.config.developmentPath(), 'vault', 'acme/api');
	execFileSync('git', ['-C', main, 'worktree', 'add', '-q', '-b', 'vault', tree]);
	server.bus.addSession({ id: 'v1', track: 'vault', type: 'free', parent: USER, repo: 'acme/api', state: 'idle' });
	writeFileSync(join(tree, '.gitignore'), '.env.secrets\n');
	writeFileSync(join(tree, '.env.secrets'), 'DATABASE_URL=postgres://vault\n');
	writeFileSync(join(tree, 'secrets.tmpl'), 'DATABASE_URL=\nSTRIPE_KEY=\n');
	const reads: string[] = [];
	signed.on('request', (r) => void (r.url().endsWith('/secrets') && reads.push(r.postData() ?? '')));
	await signed.goto(url(server, '#s=v1'));
	expect(reads).toEqual([]);
	await signed.locator('[data-secrets="acme/api@vault"]').click();
	const view = signed.locator('[data-secrets-of="acme/api@vault"]');
	await expect(view.getByText('STRIPE_KEY', { exact: true })).toBeVisible();
	await expect(view.locator('.sd-token code').first()).toHaveText(/ault$/);
	expect(reads).toEqual([JSON.stringify({ slot: 'acme/api@vault' })]);
	await view.getByRole('button', { name: 'Edit STRIPE_KEY' }).click();
	await view.locator('.sd-input-masked').fill('sk_test_vault');
	await view.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(view.locator('#secrets-note')).toHaveText('STRIPE_KEY saved to .env.secrets.');
	expect(readFileSync(join(tree, '.env.secrets'), 'utf8')).toBe('DATABASE_URL=postgres://vault\nSTRIPE_KEY=sk_test_vault\n');
	expect(existsSync(join(main, '.env.secrets'))).toBe(false);
	expect(JSON.stringify(server.bus.messages())).not.toContain('sk_test_vault');
});

/** Keep more repos beside acme/api, for followers. */
async function keep(server: Server, tmp: string, ...repos: string[]): Promise<void> {
	for (const repo of repos) {
		clone(join(devRoot(tmp), 'repos', ...repo.split('/')));
		await server.system.repos.add(USER, repo);
	}
}

test("The user adds a follower repo from a slot's Lead panel, told as they pick what it gets, and an existing slot only by choice", async ({ signed, server, tmp }) => {
	await keep(server, tmp, 'acme/web', 'acme/ops');
	server.bus.addSession({ id: 'o1', track: 'planning', type: 'free', parent: USER, repo: 'acme/ops', state: 'idle' });
	await select(signed, 's1');
	await signed.locator('[data-add-follower="acme/api@planning"]').click();
	await expect(signed.locator('#follower-dialog dialog')).toHaveJSProperty('open', true);
	await expect.poll(() => signed.locator('#follower-repo option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).toEqual(['', 'acme/ops', 'acme/web']);
	await signed.locator('#follower-repo').selectOption('acme/web');
	await expect(signed.locator('[data-test=follower-fate]')).toContainText('A new agent starts at acme/web@planning, led by acme/api@planning.');
	await signed.locator('button[data-form=add-follower]').click();
	await expect(signed.locator('#follower-dialog dialog')).toHaveJSProperty('open', false);
	expect(server.bus.liveAt('acme/web@planning')).toMatchObject({ lead: 'acme/api@planning' });
	await expect(signed.locator('[data-detail] [data-test=followers]')).toContainText('acme/web@planning');

	await signed.locator('[data-add-follower="acme/api@planning"]').click();
	await signed.locator('#follower-repo').selectOption('acme/ops');
	await expect(signed.locator('[data-fate-repo="acme/ops"]')).toHaveAttribute('data-fate', 'existing');
	await expect(signed.locator('button[data-form=add-follower]')).toBeDisabled();
	await signed.getByRole('switch', { name: 'Make the existing slot the follower' }).click();
	await signed.locator('button[data-form=add-follower]').click();
	await expect(signed.locator('#follower-dialog dialog')).toHaveJSProperty('open', false);
	expect(server.bus.session('o1').lead).toBe('acme/api@planning');
});

test("an issue's follower repos are added and dropped on its page, and Start track brings them up under its holder", async ({ signed, server, tmp }) => {
	await keep(server, tmp, 'acme/web');
	await server.system.issues.open(USER, 'loops', 'Login loops', '', 'acme/api', null, 'bug');
	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#loops')));
	await expect(signed.locator('[data-test=follower-repos]')).toContainText('none');
	await signed.locator('[data-add-issue-follower="acme/api#loops"]').click();
	await expect.poll(() => signed.locator('#issue-follower-repo option').evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).toEqual(['', 'acme/web']);
	await signed.locator('#issue-follower-repo').selectOption('acme/web');
	await signed.locator('button[data-form=issue-follower]').click();
	await expect(signed.locator('[data-follower-repo="acme/web"]')).toBeVisible();
	expect(server.bus.issue('acme/api#loops')!.followers).toEqual(['acme/web']);
	await signed.locator('[data-drop-follower="acme/web"]').click();
	await expect(signed.locator('[data-follower-repo="acme/web"]')).toHaveCount(0);
	await server.system.messaging.send(USER, 'issue_followers', { issue: 'acme/api#loops', repos: ['acme/web'] });

	await signed.locator('[data-track-issue="acme/api#loops"]').click();
	await expect(signed.locator('button[data-form=issue-track]')).toHaveText('Start track');
	await signed.locator('#track-name').fill('fix/loops');
	await expect(signed.locator('[data-test=track-fates]')).toContainText('A new agent starts at acme/web@fix/loops, led by acme/api@fix/loops.');
	await signed.locator('button[data-form=issue-track]').click();
	await expect(signed.locator('[data-detail] [data-test=track]')).toHaveText('fix/loops');
	expect(server.bus.liveAt('acme/web@fix/loops')).toMatchObject({ lead: 'acme/api@fix/loops' });
	expect(server.bus.issue('acme/api#loops')!.holder).toBe('acme/api@fix/loops');
});

test("a lead's follower request waits on the user on its page until they approve it, and a lead waiting on followers says so", async ({ signed, server, tmp }) => {
	await keep(server, tmp, 'acme/web');
	const asked = await server.system.messaging.send('acme/api@planning', 'follower', { lead: 'acme/api@planning', repo: 'acme/web', task: 'Build the page' });
	await select(signed, 's1');
	await expect(signed.locator(`[data-follower-request="${asked.requested}"]`)).toContainText('It asks for acme/web as its follower: Build the page');
	await signed.locator(`[data-approve-follower="${asked.requested}"]`).click();
	await expect(signed.locator('[data-follower-request]')).toHaveCount(0);
	expect(server.bus.liveAt('acme/web@planning')).toMatchObject({ lead: 'acme/api@planning' });
	await server.system.messaging.send('acme/api@planning', 'land', { summary: 'The change.', built: 'What was built.', title: 'Nothing here', end: true, no_code: true });
	await expect(signed.locator('[data-test=waits-on-followers]')).toContainText('acme/web@planning');
	await expect(signed.locator('[data-detail] [data-test=stage]')).toHaveText('followers');
});

const profile = (server: Server, name: string) => server.system.skills.view().profiles.find((p) => p.name === name);

test('the Skills view has two tabs: Profiles, base and defaults first, each with where it is kept and on, and Skills by source', async ({ signed, server }) => {
	await signed.goto(url(server));
	await signed.locator('#skills-link').click();
	await expect(signed).toHaveURL(/#skills$/);
	await expect(signed.locator('#profiles-tabs [role=tab]')).toHaveText([/Skills/, /Profiles/]);
	const list = signed.locator('[data-test=profiles] [data-profile]');
	await expect(list).toHaveText([/^base/, /^defaults/, /^api-service/, /^release/, /^web-app/]);
	await expect(signed.locator('[data-profile=base]')).toContainText('Every Repo, first');
	await expect(signed.locator('[data-profile=defaults]')).toContainText('Built in');
	await expect(signed.locator('[data-profile=api-service]')).toContainText('acme/api');
	await expect(signed.locator('[data-profile=api-service]')).toContainText('On for acme/api');
	await expect(signed.locator('[data-profile=web-app]')).toContainText('On for nothing yet');
	await signed.getByRole('tab', { name: /^Skills/ }).click();
	await expect(signed).toHaveURL(/#skills=skill_group$/);
	await expect(signed.locator('[data-part^="skill_group:"]')).toHaveText([/^base/, /^extra/, /^mattpocock-skills/]);
	await expect(signed.locator('[data-part="skill_group:base"]')).toContainText('Used by defaults');
	await signed.locator('[data-part="skill_group:mattpocock-skills"]').click();
	await expect(signed.locator('[data-test=origin]')).toContainText('mattpocock/skills');
	await expect(signed.locator('[data-test=skills] [data-skill=teach]')).toContainText('Not chosen');
});

test("an event's page shows its built-in handlers, its variables, and the Profiles with a handler of it", async ({ signed, server }) => {
	await signed.goto(url(server, '#sk=event:lead_given'));
	await expect(signed.locator('[data-test=builtins] [data-builtin=handover]')).toContainText('{{lead}}');
	await expect(signed.locator('[data-test=variables]')).toContainText('{{lead}}');
	await expect(signed.locator('[data-test=handled-by]')).toContainText('api-service');
});

test("a Profile's page saves each change at once where its Repo's git ignores .coord_repo/: skills, Event Handlers, Actions, and where it is on", async ({ signed, server }) => {
	await signed.goto(url(server, '#pf=web-app'));
	const view = signed.locator('[data-view=kept-profile]');
	await expect(view.locator('[data-test=kept]')).toContainText('Saved at once');
	await view.locator('[data-from=extra]').getByRole('checkbox', { name: /^questions/ }).uncheck();
	await expect.poll(() => profile(server, 'web-app')!.skills.extra).toEqual(['artifacts', 'markdown-review', 'serve']);
	await view.getByRole('button', { name: 'Take from a Skill Group' }).click();
	await signed.locator('#take-from').selectOption('mattpocock-skills');
	await signed.locator('#take-dialog').getByRole('button', { name: 'Add' }).click();
	await expect.poll(() => profile(server, 'web-app')!.skills['mattpocock-skills']).toBe('all');
	await view.locator('#add-handler').click();
	await signed.locator('#h-event').selectOption('pr_feedback');
	await signed.locator('#h-text').fill('Answer every review comment.');
	await signed.locator('#handler-dialog').getByRole('button', { name: 'Add' }).click();
	await expect.poll(() => profile(server, 'web-app')!.handlers.find((h) => h.name === 'pr-feedback')).toEqual({ name: 'pr-feedback', event: 'pr_feedback', text: 'Answer every review comment.' });
	await view.locator('#add-action').click();
	await signed.locator('#a-label').fill('Ship it');
	await signed.locator('#a-task').fill('Ship {{repo}}.');
	await signed.locator('#action-dialog').getByRole('button', { name: 'Add' }).click();
	await expect.poll(() => profile(server, 'web-app')!.actions).toEqual([{ name: 'ship-it', description: '', label: 'Ship it', view: 'repo', task: 'Ship {{repo}}.' }]);
	await view.locator('#turn-on').click();
	await signed.locator('#turn-to').selectOption('acme/api');
	await signed.locator('#turn-dialog').getByRole('button', { name: 'Turn on' }).click();
	await expect.poll(() => profile(server, 'web-app')!.on_for).toEqual(['acme/api']);
	await signed.goto(url(server, '#pf=base'));
	await expect(signed.locator('#add-handler')).toHaveCount(0);
	await expect(signed.locator('[data-test=handlers] [data-builtin=handover]')).toBeVisible();
});

test("a Profile's Event Handlers and Actions show their variables on their rows and in their dialogs", async ({ signed, server }) => {
	await signed.goto(url(server, '#pf=web-app'));
	const view = signed.locator('[data-view=kept-profile]');
	await view.locator('#add-handler').click();
	const hd = signed.locator('#handler-dialog');
	await expect(hd.locator('[data-test=dialog-variables]')).toContainText("in a handler's text");
	await expect(hd).toContainText("{{slot}} The agent's slot, as org/repo@track.");
	await expect(hd).not.toContainText('{{turns}}');
	await signed.locator('#h-event').selectOption('turn_ended');
	await expect(hd).toContainText('{{turns}} How many turns the agent has finished.');
	await signed.locator('#h-event').selectOption('plan_approved');
	await signed.locator('#h-text').fill('Build {{issue}}.');
	await hd.getByRole('button', { name: 'Add' }).click();
	await expect(view.locator('[data-handler] [data-test=handler-variables]').last()).toContainText('{{issue}}');
	await view.locator('#add-action').click();
	const ad = signed.locator('#view #action-dialog');
	await expect(ad).toContainText("{{repo}} The view's repo, as org/repo.");
	await expect(ad).not.toContainText('{{track}}');
	await signed.locator('#a-view').selectOption('slot');
	await expect(ad).toContainText("{{track}} The view's track.");
	await signed.locator('#a-label').fill('Look');
	await signed.locator('#a-task').fill('Look at {{slot}}.');
	await ad.getByRole('button', { name: 'Add' }).click();
	await expect(view.locator('[data-action=look] [data-test=action-variables]')).toHaveText('Variables {{repo}} {{slot}} {{track}} {{user}}');
});

test('defaults is turned off for a Repo on its page, and back on', async ({ signed, server }) => {
	await signed.goto(url(server, '#pf=defaults'));
	await signed.locator('#turn-off').click();
	await signed.locator('#off-to').selectOption('acme/api');
	await signed.locator('#off-dialog').getByRole('button', { name: 'Turn off' }).click();
	await expect.poll(() => server.bus.repo('acme/api')!.settings.defaults).toBe('off');
	await signed.locator('[data-off-for="acme/api"]').getByRole('button', { name: 'Turn back on for acme/api' }).click();
	await expect.poll(() => server.bus.repo('acme/api')!.settings.defaults).toBe('on');
});

test('a new Profile is made in the Repo chosen, and deleted from its page', async ({ signed, server }) => {
	await signed.goto(url(server, '#skills'));
	await signed.locator('#new-profile').click();
	const dialog = signed.locator('#new-profile-dialog');
	await dialog.locator('#new-profile-name').fill('api-service');
	await expect(dialog).toContainText('A Profile named api-service exists');
	await dialog.locator('#new-profile-name').fill('docs');
	await expect(dialog.getByRole('button', { name: 'Create' })).toBeDisabled();
	await dialog.locator('#new-profile-kept').selectOption('acme/api');
	await dialog.getByRole('button', { name: 'Create' }).click();
	await expect(signed).toHaveURL(/#pf=docs$/);
	await expect.poll(() => profile(server, 'docs')?.kept.repo).toBe('acme/api');
	await signed.locator('#delete-profile').click();
	await signed.locator('#delete-profile-dialog').getByRole('button', { name: 'Delete' }).click();
	await expect(signed).toHaveURL(/#skills=profile$/);
	await expect.poll(() => profile(server, 'docs')).toBeUndefined();
});

test('a folder is chosen in the FileBrowser and attached as a source, then detached once no Profile takes from it', async ({ signed, server, tmp }) => {
	const folder = join(devRoot(tmp), 'repos', 'acme', 'skills');
	skillFolder(join(folder, 'skills', 'api-style'), 'How acme writes its APIs.');
	skillFolder(join(folder, 'skills', 'grilling'), "acme's own grilling.");
	const was = process.env.HOME;
	process.env.HOME = tmp;
	try {
		await signed.goto(url(server, '#skills=skill_group'));
		await signed.locator('#attach-folder').click();
		const browser = signed.getByRole('dialog', { name: 'Choose a folder' });
		for (const name of ['Development', 'repos', 'acme', 'skills']) await browser.getByRole('option', { name }).dblclick();
		await browser.getByRole('button', { name: 'Select this folder' }).click();
		const dialog = signed.locator('#part-dialog');
		await expect(dialog.locator('#part-name')).toHaveValue('skills');
		await expect(dialog).toContainText('~/Development/repos/acme/skills');
		await dialog.locator('#part-name').fill('acme-skills');
		await dialog.getByRole('button', { name: 'Attach' }).click();
		await expect(signed).toHaveURL(/#sk=skill_group:acme-skills$/);
		await expect.poll(() => server.bus.skills().attachments['acme-skills']?.path).toBe('$DEVELOPMENT/repos/acme/skills');
		await expect(signed.locator('[data-test=folder]')).toContainText('$DEVELOPMENT/repos/acme/skills');
		await expect(signed.locator('[data-test=skills] [data-skill=api-style]')).toContainText('How acme writes its APIs.');
		await saveProfile(server.system, 'acme', { skills: { 'acme-skills': ['api-style'] } });
		await signed.reload();
		await expect(signed.locator('#delete-part')).toBeDisabled();
		await expect(signed.locator('#delete-part')).toHaveAttribute('title', /acme/);
		await saveProfile(server.system, 'acme', { skills: {} });
		await signed.reload();
		await signed.locator('#delete-part').click();
		await expect(signed).toHaveURL(/#skills=skill_group$/);
		await expect.poll(() => server.bus.skills().attachments['acme-skills']).toBeUndefined();
	} finally {
		process.env.HOME = was;
	}
});

test("an Action's button shows on the views of the Repos its Profile is on for, and starts an agent told its task with that Profile", async ({ signed, server }) => {
	await saveProfile(server.system, 'planning', { on_for: ['acme/api'], actions: [{ name: 'plan-it', label: 'Plan it', view: 'issue', task: 'Plan {{issue}} for {{user}}.' }] });
	await signed.goto(url(server, '#r=' + encodeURIComponent('acme/api')));
	await expect(signed.locator('[data-action=plan-it]')).toHaveCount(0);
	await signed.locator('[data-action=release]').click();
	const dialog = signed.locator('#action-dialog');
	await expect(dialog.locator('#action-task')).toHaveValue(/^Release acme\/api: read what landed/);
	await expect(dialog.locator('#action-track')).toHaveValue(/^release-\d{4}-\d{2}-\d{2}$/);
	await dialog.locator('#action-track').fill('release-one');
	await dialog.getByRole('button', { name: 'Start' }).click();
	await expect(signed).toHaveURL(/#s=/);
	const started = server.bus.sessions().find((x) => x.track === 'release-one')!;
	expect(started).toMatchObject({ repo: 'acme/api', type: 'free', profile: 'release' });
	expect(server.bus.issue('acme/api#release-one')).toMatchObject({ state: 'held', holder: 'acme/api@release-one' });
	await expect(signed.locator('[data-test=profile]')).toContainText('release');

	await server.system.issues.open(USER, 'csv', 'Export CSV', '', 'acme/api');
	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#csv')));
	await signed.locator('[data-action=plan-it]').click();
	await expect(signed.locator('#action-task')).toHaveValue(/^Plan acme\/api#csv for .+\.$/);
	await signed.locator('#action-track').fill('csv');
	await signed.locator('#action-dialog').getByRole('button', { name: 'Start' }).click();
	await expect.poll(() => server.bus.issue('acme/api#csv')?.holder).toBe('acme/api@csv');
});

test('a Profile folder that does not read is named in the banner while the rest load', async ({ signed, server }) => {
	const dir = join(server.system.repos.checkout('acme/api'), '.coord_repo', 'profiles', 'broken');
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'profile.toml'), 'on_for = "acme/api"\n');
	await server.system.skills.reread('acme/api');
	await signed.goto(url(server, '#r=' + encodeURIComponent('acme/api')));
	await expect(signed.locator('[data-action=release]')).toBeVisible();
	const notice = signed.locator('[data-notice=record]');
	await expect(notice).toContainText('acme/api: .coord_repo/profiles/broken skipped');
	await expect(notice).toContainText('on_for');
});

test("Profiles from before show on the Profiles tab and move into the Repo picked", async ({ signed, server }) => {
	server.bus.setMovingProfiles([{ name: 'old', description: 'From the Home.', skills: {}, on_for: ['acme/api'], handlers: [], actions: [] }]);
	await signed.goto(url(server, '#skills=profile'));
	await expect(signed.locator('[data-test=moving] [data-moving=old]')).toContainText('From before');
	await signed.locator('#move-profiles').click();
	await signed.locator('#move-to').selectOption('acme/api');
	await signed.locator('#move-profiles-dialog').getByRole('button', { name: 'Move' }).click();
	await expect.poll(() => profile(server, 'old')?.kept.repo).toBe('acme/api');
	await expect(signed.locator('[data-test=moving]')).toHaveCount(0);
});

test("a Repo turns its Profiles on and off, and orders them, on its Settings view; its page lists them in that order", async ({ signed, server }) => {
	await signed.goto(url(server, '#rs=' + encodeURIComponent('acme/api')));
	const view = signed.locator('[data-repo-settings="acme/api"]');
	await view.getByRole('button', { name: 'Agents' }).click();
	await expect(view.getByRole('checkbox', { name: /^defaults/ })).toBeChecked();
	await expect(view.getByRole('checkbox', { name: /^api-service/ })).toBeChecked();
	await view.getByRole('checkbox', { name: /^web-app/ }).check();
	await expect.poll(() => profile(server, 'web-app')!.on_for).toEqual(['acme/api']);
	await view.getByRole('checkbox', { name: /^defaults/ }).uncheck();
	await expect.poll(() => server.bus.repo('acme/api')!.settings.defaults).toBe('off');
	await server.system.messaging.send(USER, 'repo_settings', { repo: 'acme/api', settings: { order: ['web-app', 'release', 'api-service'] } });
	await signed.goto(url(server, '#r=' + encodeURIComponent('acme/api')));
	const row = signed.locator('[data-repo-detail="acme/api"] [data-test=repo-profile] a[data-profile]');
	await expect(row).toHaveText(['base', 'web-app', 'release', 'api-service']);
	await row.nth(1).click();
	await expect(signed).toHaveURL(/#pf=web-app$/);
});

/** GitHub as the page's tests see it: every account an active member of every org, so no test reaches GitHub. */
function memberOfAll(server: Server): void {
	(server.system.logins as unknown as { github: { member: () => Promise<boolean> } }).github = { member: async () => true };
}

test('Settings lists the GitHub logins; a row opens its login, whose email is checked as an email and which Delete removes', async ({ signed, server, tmp }) => {
	server.system.bus.importLogins([
		{ login: 'ada', ssh_key: join(tmp, 'id_ed25519_github_ada'), name: 'Ada Lovelace', email: 'ada@acme.example', orgs: ['acme'] },
		{ login: 'ada-home', ssh_key: join(tmp, 'id_ed25519_github_home'), name: 'Ada', email: 'ada@example.com', orgs: [] }
	]);
	await signed.locator('#open-settings').click();
	await signed.locator('.sd-settings-cat', { hasText: 'GitHub' }).click();
	const rows = signed.locator('[data-login]');
	await expect(rows).toHaveCount(2);
	await expect(rows.first()).toContainText('ada');
	await expect(rows.first()).toContainText('Not checked yet · Ada Lovelace <ada@acme.example> · acme');
	await rows.first().click();
	const dialog = signed.locator('#login-dialog');
	await expect(dialog.locator('#login-email')).toHaveValue('ada@acme.example');
	await expect(dialog.locator('.sd-switch-row', { hasText: 'acme' }).locator('.sd-switch')).toHaveAttribute('aria-checked', 'true');
	await dialog.locator('#login-email').fill('ada@');
	await dialog.locator('#login-name').focus();
	await expect(dialog).toContainText('Enter an email address, like you@example.com.');
	await dialog.locator('[data-delete-login="ada"]').click();
	await expect(rows).toHaveCount(1);
	expect(server.system.logins.list().map((l) => l.login)).toEqual(['ada-home']);
});

test('Add login keeps an org typed in listed once switched off, and a server that writes nothing says so on save', async ({ signed }) => {
	await signed.locator('#open-settings').click();
	await signed.locator('.sd-settings-cat', { hasText: 'GitHub' }).click();
	await signed.locator('#add-login').click();
	const dialog = signed.locator('#login-dialog');
	await dialog.locator('#login-new-org').fill('hooli');
	await dialog.locator('#login-new-org').press('Enter');
	const hooli = dialog.locator('.sd-switch-row', { hasText: 'hooli' }).locator('.sd-switch');
	await expect(hooli).toHaveAttribute('aria-checked', 'true');
	await hooli.click();
	await expect(hooli).toHaveAttribute('aria-checked', 'false');
	await dialog.locator('#login-pick').selectOption({ label: 'Sign in to GitHub…' });
	await dialog.locator('#login-name').fill('Ada');
	await dialog.locator('#login-email').fill('ada@example.com');
	await dialog.locator('button[type=submit]').click();
	await expect(dialog).toContainText('a Sandbox or test server signs in to nothing');
});

test("the Repos view shows each org's login and its check, and Set login points the org at a login the bus keeps", async ({ signed, server, tmp }) => {
	memberOfAll(server);
	server.system.bus.importLogins([{ login: 'ada', ssh_key: join(tmp, 'id_ed25519_github_ada'), name: 'Ada Lovelace', email: 'ada@acme.example', orgs: [] }]);
	await signed.locator('#repos-link').click();
	const acme = signed.locator('[data-org-account="acme"]');
	await expect(acme.locator('[data-test=login-check]')).toHaveText('No login');
	await signed.locator('[data-org-login="acme"]').click();
	await signed.locator('#org-login-pick').selectOption('ada');
	await signed.locator('#org-login-dialog button[type=submit]').click();
	await expect(acme).toContainText('ada');
	await expect(acme.locator('[data-test=login-check]')).toHaveText(/Checked|Problem/);
	expect(server.system.logins.loginFor('acme')?.login).toBe('ada');
	await expect(acme.locator('[data-test=login-problem]')).toContainText('is missing');
});

/** Hold the page's requests to a path for a while before the server sees them, as a slow bus would. */
const slow = (page: Page, path: string, ms = 1500) =>
	page.route(`**/${path}*`, async (route) => {
		await new Promise((r) => setTimeout(r, ms));
		await route.continue();
	});

test('a button whose request is slow spins until it is answered, and a second press sends nothing', async ({ signed, server }) => {
	await select(signed, 'r1');
	await slow(signed, 'act');
	const sent: string[] = [];
	signed.on('request', (r) => r.url().endsWith('/act') && sent.push(r.postData() ?? ''));
	const stop = signed.locator('[data-stop="acme/api@api/review"]');
	await stop.click();
	await expect(stop).toHaveAttribute('aria-disabled', 'true');
	await stop.click({ force: true });
	await expect(stop).toHaveAttribute('aria-busy', 'true');
	await expect(stop.locator('.sd-spinner')).toBeVisible();
	await expect.poll(() => server.bus.session('r1').ended).not.toBeNull();
	await expect(stop).toHaveCount(0);
	expect(sent).toHaveLength(1);
});

test('a dialog spins its action and locks while the bus answers, closes on success, and keeps a refusal open', async ({ signed, server }) => {
	await select(signed, 'r1');
	await slow(signed, 'act');
	await signed.locator('[data-to="acme/api@api/review"]').click();
	const dialog = signed.locator('#send-dialog dialog');
	await signed.locator('#text').fill('carry on');
	const action = signed.locator('button[data-form=send]');
	await action.click();
	await expect(action).toHaveAttribute('aria-busy', 'true');
	await signed.locator('#send-dialog [data-close=send-dialog]').click({ force: true });
	await expect(dialog).toHaveJSProperty('open', true);
	await expect(dialog).toHaveJSProperty('open', false);
	expect(server.bus.snapshot().messages.at(-1)!.body.text).toBe('carry on');

	await signed.locator('[data-to="acme/api@api/review"]').click();
	await signed.evaluate(() => (document.getElementById('to') as HTMLSelectElement).add(new Option('not a slot')));
	await signed.locator('#to').selectOption('not a slot');
	await signed.locator('#text').fill('anyone?');
	await action.click();
	await expect(action).toHaveAttribute('aria-busy', 'true');
	await expect(signed.locator('#send-note')).not.toHaveText('');
	await expect(dialog).toHaveJSProperty('open', true);
	await expect(signed.locator('#text')).toHaveValue('anyone?');
	await expect(action).not.toHaveAttribute('aria-busy', 'true');
});

test('Clean up spins while it reads the worktree, and its dialog opens once the read is done', async ({ signed }) => {
	await select(signed, 'x1');
	await slow(signed, 'cleanup.json');
	const trash = signed.locator('[data-trash="x1"]');
	await trash.click();
	await expect(trash).toHaveAttribute('aria-busy', 'true');
	await expect(signed.locator('#cleanup-dialog dialog')).toHaveJSProperty('open', false);
	await expect(signed.locator('#cleanup-dialog dialog')).toHaveJSProperty('open', true);
	await expect(trash).not.toHaveAttribute('aria-busy', 'true');
});

/** Each icon a page links in its head, with the type it is served as, fetched without the paired cookie. */
async function iconLinks(page: Page): Promise<Record<string, { status: number; type: string }>> {
	return page.evaluate(async () => {
		const hrefs = [...document.querySelectorAll<HTMLLinkElement>('link[rel=icon], link[rel=apple-touch-icon], link[rel=manifest]')].map((l) => l.href);
		const manifest = hrefs.find((h) => h.endsWith('.webmanifest'));
		if (manifest) {
			const icons = ((await (await fetch(manifest, { credentials: 'omit' })).json()) as { icons: { src: string }[] }).icons;
			hrefs.push(...icons.map((i) => new URL(i.src, manifest).href));
		}
		const answers = await Promise.all(hrefs.map(async (h) => {
			const r = await fetch(h, { credentials: 'omit' });
			return [new URL(h).pathname, { status: r.status, type: r.headers.get('content-type') ?? '' }] as const;
		}));
		return Object.fromEntries(answers);
	});
}

const ICONS = {
	'/favicon.ico': { status: 200, type: expect.stringMatching(/icon/) },
	'/favicon.svg': { status: 200, type: 'image/svg+xml' },
	'/apple-touch-icon.png': { status: 200, type: 'image/png' },
	'/manifest.webmanifest': { status: 200, type: expect.stringMatching(/manifest\+json/) },
	'/icon-192.png': { status: 200, type: 'image/png' },
	'/icon-512.png': { status: 200, type: 'image/png' },
	'/icon-maskable-512.png': { status: 200, type: 'image/png' }
};

test('every page links the app icons, served before pairing, and the sidebar and a document show the Small Mark', async ({ signed, server, tmp }) => {
	expect(await iconLinks(signed)).toEqual(ICONS);
	const mark = signed.locator('nav .sd-side-brand img.brand-mark');
	await expect(mark).toHaveAttribute('src', /^data:image\/svg\+xml/);
	expect(await mark.evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth))).toBeGreaterThan(0);

	const { link } = await withDoc(server, tmp);
	await signed.goto(url(server, new URL(link).pathname.slice(1)));
	await expect(signed.locator('.sd-side-brand img.brand-mark')).toBeVisible();
	expect(await iconLinks(signed)).toEqual(ICONS);

	const other = await signed.context().browser()!.newContext();
	try {
		const stranger = await other.newPage();
		await stranger.goto(url(server));
		await expect(stranger).toHaveURL(/\/pair$/);
		expect(await iconLinks(stranger)).toEqual(ICONS);
	} finally {
		await other.close();
	}
});

test("an issue's links show in its Properties by label, each opening in a new tab", async ({ signed, server }) => {
	const JIRA = 'https://acme.atlassian.net/browse/API-311';
	await server.system.issues.open(USER, 'links', 'Login loops', '', 'acme/api', null, 'bug', null, [{ label: 'Jira ticket API-311', url: JIRA }]);
	await signed.goto(url(server, '#i=' + encodeURIComponent('acme/api#links')));
	const link = signed.locator(`[data-issue-link="${JIRA}"] a`);
	await expect(link).toHaveText('Jira ticket API-311');
	await expect(link).toHaveAttribute('href', JIRA);
	await expect(link).toHaveAttribute('target', '_blank');
	await server.system.messaging.send(USER, 'issue_link', { issue: 'acme/api#links', label: 'x', url: JIRA, remove: true });
	await signed.reload();
	await expect(signed.locator('[data-test=issue-links]')).toContainText('none');
});
