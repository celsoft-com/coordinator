import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { WorktreeBusy } from '../src/lib/server/herdr';
import { isLive, SEAN, slotOf, type Session } from '../src/lib/server/model';
import type { System } from '../src/lib/server/system';
import { add, clone, makeSystem } from './helpers';

const API = 'acme/api';

afterEach(() => {
	vi.unstubAllEnvs();
});

function argv(system: System, session: Session): string[] {
	return JSON.parse(readFileSync(join(system.launcher.state, 'agents', session.id, 'launch.json'), 'utf8'));
}

/** Python's shlex.join, so the launch script is checked against the quoting a shell reads back. */
function shlexJoin(words: string[]): string {
	return words.map((w) => (w && /^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'"'"'`)}'`)).join(' ');
}

test("an agent starts on a new track, in its starter's repo's slot", async () => {
	const { system, tmp } = makeSystem();
	add(system, 'a', { repo: API, track: 'main-work' });
	const s = await system.launcher.start('free', 'look', 'look around', `${API}@main-work`);
	expect(s.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
	expect(slotOf(s)).toBe('acme/api@look');
	expect([s.parent, s.task, s.repo]).toEqual(['acme/api@main-work', 'look around', API]);
	expect(s.cwd).toBe(join(tmp, 'Development', 'worktrees', 'look', 'acme', 'api'));
	await expect(system.launcher.start('boss', 'x', 'x', SEAN, API)).rejects.toThrow(/unknown Agent Type/);
});

test('only real clones with commits are repos, and Sean must name one', async () => {
	const { system, tmp } = makeSystem();
	expect(await system.catalogs.repoList()).toEqual([API]);
	for (const bad of ['acme/notes', 'acme/wt', '../etc'])
		await expect(system.launcher.start('free', 'k', 'x', SEAN, bad)).rejects.toThrow(/no repo/);
	await expect(system.launcher.start('free', 'k', 'x', SEAN)).rejects.toThrow(/name the repo/);
	clone(join(tmp, 'Development', 'repos', 'acme', 'empty'), false);
	await system.repos.add(SEAN, 'acme/empty');
	await expect(system.launcher.start('free', 'k', 'x', SEAN, 'acme/empty')).rejects.toThrow(/acme\/empty has no commits yet/);
	vi.stubEnv('HOME', tmp);
	system.config.change({ development_root: '~/Development' });
	expect(await system.catalogs.repoList()).toEqual([API, 'acme/empty']);
});

test('repos are listed in case-insensitive order', async () => {
	const { system, tmp } = makeSystem();
	for (const repo of ['Zeta/b', 'alpha/a']) clone(join(tmp, 'Development', 'repos', repo));
	expect(await system.catalogs.repoList()).toEqual([API, 'alpha/a', 'Zeta/b']);
});

test('a slot has one live agent, and a track has one slot per repo', async () => {
	const { system, tmp } = makeSystem();
	clone(join(tmp, 'Development', 'repos', 'acme', 'web'));
	const first = await system.launcher.start('free', 'web/login', 'x', SEAN, API);
	await system.launcher.start('free', 'web/login', 'x', SEAN, 'acme/web');
	await expect(system.launcher.start('free', 'web/login', 'x', SEAN, API)).rejects.toThrow(
		/acme\/api@web\/login already has an agent running/
	);
	await system.launcher.stop(slotOf(first)!);
	await system.launcher.start('free', 'web/login', 'x', SEAN, API);
});

test.each(['a..b', 'has space', '-x', 'x.lock', 'x/', 'a//b', ''])('a track must be a git branch name: %j', async (track) => {
	const { system } = makeSystem();
	await expect(system.launcher.start('free', track, 'x', SEAN, API)).rejects.toThrow(/git branch name/);
});

test("a launch runs in a worktree named by its track, with Claude's name and id set", async () => {
	const { system, herdr, tmp } = makeSystem();
	system.launcher.launches = true;
	const s = await system.launcher.start('free', 'web/login', 'x', SEAN, API);
	const dev = join(tmp, 'Development');
	const folder = join(system.launcher.state, 'agents', s.id);
	expect(herdr.launched).toEqual([
		[join(dev, 'repos', 'acme', 'api'), API, 'web/login', join(dev, 'worktrees', 'web', 'login', 'acme', 'api'), ['sh', join(folder, 'launch.sh')]]
	]);
	expect(readFileSync(join(folder, 'launch.sh'), 'utf8')).toBe(`exec ${shlexJoin(argv(system, s))}\n`);
	expect(system.bus.session(s.id).pane).toBe('w1:p11');
	const launched = argv(system, s);
	expect(launched[launched.indexOf('--session-id') + 1]).toBe(s.id);
	expect(launched[launched.indexOf('--name') + 1]).toBe('web/login');
});

test('an agent is told its repo, track, slot, and worktree, and the catalog', async () => {
	const { system } = makeSystem();
	const s = await system.launcher.start('free', 'web/login', 'x', SEAN, API);
	const prompt = readFileSync(join(system.launcher.state, 'agents', s.id, 'prompt.md'), 'utf8');
	expect(prompt).toContain(`Your repo is ${API}, your track is web/login, and your slot is acme/api@web/login`);
	expect(prompt).toContain(`You work in the worktree ${s.cwd} on branch web/login`);
	expect(prompt).toContain('Sean started you');
	expect(prompt).toContain('The bus catalog.');
	expect(prompt).toContain('- issue_open (slug, title, type?, description?, repo?, holder?, blocked_by?)');
});

test('every agent gets Remote Control by the setting, so Sean answers it in its own session', async () => {
	const { system } = makeSystem();
	add(system, 'a', { repo: API, track: 'main' });
	const mine = await system.launcher.start('free', 'mine', 'x', SEAN, API);
	const theirs = await system.launcher.start('free', 'theirs', 'x', `${API}@main`);
	expect(argv(system, mine)[argv(system, mine).indexOf('--remote-control') + 1]).toBe('mine');
	expect(argv(system, theirs)[argv(system, theirs).indexOf('--remote-control') + 1]).toBe('theirs');
	system.config.change({ remote_control_for_sean: false });
	expect(argv(system, await system.launcher.start('free', 'later', 'x', SEAN, API))).not.toContain('--remote-control');
});

test('only a live agent is stopped, by its slot', async () => {
	const { system } = makeSystem();
	const s = await system.launcher.start('free', 'k', 'x', SEAN, API);
	await system.launcher.stop(slotOf(s)!);
	expect(system.bus.session(s.id).state).toBe('stopped');
	expect(isLive(system.bus.session(s.id))).toBe(false);
	await expect(system.launcher.stop(slotOf(s)!)).rejects.toThrow(/no agent is running at acme\/api@k/);
});

test('a worktree another Session works in refuses the start and says why', async () => {
	const { system, herdr } = makeSystem();
	system.launcher.launches = true;
	herdr.launchInWorktree = async () => {
		throw new WorktreeBusy('web/login', '/w', ['someone-else']);
	};
	await expect(system.launcher.start('free', 'web/login', 'x', SEAN, API)).rejects.toThrow(
		/could not start acme\/api@web\/login: a Claude Session is already working on branch web\/login/
	);
	const failed = system.bus.latestAt('acme/api@web/login')!;
	expect(failed.state).toBe('failed');
	expect(isLive(failed)).toBe(false);
});

test("a track is refused as the repo's default branch, by case alone, or beside a branch git cannot hold with it", async () => {
	const { system, tmp } = makeSystem();
	const checkout = join(tmp, 'Development', 'repos', 'acme', 'api');
	execFileSync('git', ['-C', checkout, 'branch', 'web']);
	add(system, 'a', { repo: 'acme/other', track: 'fix-login' });
	for (const [track, why] of [
		['main', /main is the default branch of acme\/api/],
		['MAIN', /MAIN is the default branch of acme\/api/],
		['Fix-Login', /Fix-Login differs from fix-login only by case/],
		['WEB', /WEB differs from web only by case/],
		['web/login', /acme\/api has a branch web, and git cannot hold web\/login beside it/],
		['@', /A track is a git branch name/]
	] as const)
		await expect(system.launcher.start('free', track, 'x', SEAN, API)).rejects.toThrow(why);
	execFileSync('git', ['-C', checkout, 'branch', 'api/x']);
	await expect(system.launcher.start('free', 'api', 'x', SEAN, API)).rejects.toThrow(/has a branch api\/x/);
	expect(slotOf(await system.launcher.start('free', 'Web-Login', 'x', SEAN, API))).toBe('acme/api@Web-Login');
});

test('a repo is named with its exact spelling', async () => {
	const { system } = makeSystem();
	await expect(system.launcher.start('free', 'k', 'x', SEAN, 'Acme/API')).rejects.toThrow(/no repo Acme\/API; it is spelled acme\/api/);
});
