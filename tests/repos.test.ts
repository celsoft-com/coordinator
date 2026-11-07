import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { USER } from '../src/lib/server/model';
import { isRepo, repoFrom } from '../src/lib/schemas/repo';
import { transcriptsOf } from '../src/lib/server/transcripts';
import { add, clone, devRoot, makeSystem, refusal, tmpPath } from './helpers';

const API = 'acme/api';
const git = (path: string, ...args: string[]) =>
	execFileSync('git', ['-C', path, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();

test.each([
	['acme/api', 'acme/api'],
	['  acme/api.git ', 'acme/api'],
	['https://github.com/acme/api', 'acme/api'],
	['https://github.com/acme/api.git', 'acme/api'],
	['https://www.github.com/acme/api/pull/12', 'acme/api'],
	['https://github.com/acme/api/tree/main/src?x=1#L2', 'acme/api'],
	['github.com/acme/api/issues', 'acme/api'],
	['git@github.com:acme/api.git', 'acme/api'],
	['git@github.com-acme:acme/api.git', 'acme/api'],
	['ssh://git@github.com/acme/api', 'acme/api'],
	['git+https://github.com/acme/my.repo.git', 'acme/my.repo'],
	['https://github.com/acme', null],
	['https://gitlab.com/acme/api', null],
	['acme', null],
	['../etc', null],
	['', null]
])('%j names %j', (input, repo) => {
	expect(repoFrom(input)).toBe(repo);
});

test('only org/repo itself is a repo name', () => {
	expect(isRepo('acme/api')).toBe(true);
	for (const bad of ['https://github.com/acme/api', 'acme/api.git', 'acme', 'acme/api/x']) expect(isRepo(bad)).toBe(false);
});

test('the first ask imports the clones under the development folder once, and never scans again', async () => {
	const { system, tmp } = makeSystem();
	expect(system.bus.repos()).toBeNull();
	const [imported] = await system.repos.list();
	expect(imported).toMatchObject({ repo: API, path: join(tmp, 'Development', 'repos', API), default_branch: 'main', imported: true, added_by: USER });
	clone(join(tmp, 'Development', 'repos', 'acme', 'web'));
	expect(await system.repos.names()).toEqual([API]);
});

test('a bus with no repos left does not import again', async () => {
	const { system } = makeSystem();
	await system.repos.list();
	await system.repos.forget(USER, API);
	expect(await system.repos.names()).toEqual([]);
});

test('adding records the clone at its place, from any GitHub URL, once', async () => {
	const { system, tmp } = makeSystem();
	await system.repos.list();
	clone(join(tmp, 'Development', 'repos', 'acme', 'web'));
	const out = await system.repos.add('acme/api@x', 'https://github.com/acme/web/pull/3');
	expect(out).toMatchObject({ added: true, cloned: false, repo: { repo: 'acme/web', added_by: 'acme/api@x', imported: false } });
	expect((await system.repos.add(USER, 'git@github.com:Acme/Web.git')).added).toBe(false);
	expect(await system.repos.names()).toEqual([API, 'acme/web']);
	expect((await refusal(() => system.repos.add(USER, 'https://github.com/acme'))).message).toMatch(/Name a repo/);
});

test('adding a repo not yet cloned clones it to its place first', async () => {
	const { system, tmp } = makeSystem();
	const cloned: string[] = [];
	system.repos.git.clone = async (root: string, repo: string) => {
		cloned.push(repo);
		return clone(join(root, 'repos', repo));
	};
	const out = await system.repos.add(USER, 'acme/new');
	expect(cloned).toEqual(['acme/new']);
	expect(out).toMatchObject({ added: true, cloned: true, repo: { path: join(tmp, 'Development', 'repos', 'acme', 'new') } });
	system.repos.git.clone = async () => {
		throw new Error('could not clone acme/gone: denied');
	};
	expect((await refusal(() => system.repos.add(USER, 'acme/gone'))).message).toMatch(/denied/);
	expect(await system.repos.names()).toEqual([API, 'acme/new']);
});

test('the default branch is the remote HEAD, else the checked out branch', async () => {
	const { system, tmp } = makeSystem();
	await system.repos.list();
	const path = clone(join(tmp, 'Development', 'repos', 'acme', 'web'));
	git(path, 'checkout', '-q', '-b', 'trunk');
	expect((await system.repos.add(USER, 'acme/web')).repo.default_branch).toBe('trunk');
	git(path, 'update-ref', 'refs/remotes/origin/develop', 'HEAD');
	git(path, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
	expect((await system.repos.detail('acme/web')).default_branch).toBe('trunk');
	expect((await system.repos.detail('acme/web', true)).default_branch).toBe('develop');
});

test('only user forgets a repo, never while it has an agent running or open issues', async () => {
	const { system } = makeSystem();
	await system.repos.list();
	add(system, 'a', { repo: API, track: 'x' });
	expect((await refusal(() => system.repos.forget('acme/api@x', API))).message).toMatch(/only user/);
	expect((await refusal(() => system.repos.forget(USER, API))).message).toMatch(/agents running at acme\/api@x/);
	system.bus.updateSession('a', { ended: '2026-11-02T00:00:00+00:00', state: 'stopped' });
	await system.issues.open(USER, 'fix', 'Fix it', '', API);
	expect((await refusal(() => system.repos.forget(USER, API))).message).toMatch(/open or held issues: acme\/api#fix/);
	system.issues.close(USER, 'acme/api#fix', 'done');
	expect((await system.repos.forget(USER, API)).repo).toBe(API);
	expect(await system.catalogs.repoList()).toEqual([]);
});

test("a repo's detail joins its branches and worktrees to slots and issues, and lists worktrees outside the layout", async () => {
	const { system, tmp } = makeSystem();
	const checkout = join(tmp, 'Development', 'repos', 'acme', 'api');
	const wt = join(tmp, 'Development', 'worktrees', 'login', 'acme', 'api');
	git(checkout, 'worktree', 'add', '-q', '-b', 'login', wt);
	git(wt, 'commit', '-q', '--allow-empty', '-m', 'feat: log in');
	git(checkout, 'branch', 'spike');
	const stray = join(tmp, 'stray');
	git(checkout, 'worktree', 'add', '-q', '--detach', stray);
	mkdirSync(join(tmp, 'Development', 'worktrees', 'other'), { recursive: true });
	add(system, 'a', { repo: API, track: 'login', cwd: wt });
	await system.issues.open(USER, 'login', 'Log in', '', API, 'acme/api@login');
	await system.issues.open(USER, 'later', 'Later', '', API);

	const d = await system.repos.detail(API);
	expect(d).toMatchObject({ repo: API, default_branch: 'main', live: 1, slots: 1, open_issues: 2, remote: null });
	expect(d.branches.map((b) => b.name)).toEqual(['main', 'login', 'spike']);
	const [main, login, spike] = d.branches;
	expect(main).toMatchObject({ default: true, worktree: checkout, slot: null, unpushed: 1 });
	expect(login).toMatchObject({ default: false, ahead: 1, behind: 0, unpushed: 2, subject: 'feat: log in' });
	expect(realpathSync(login.worktree!)).toBe(realpathSync(wt));
	expect(login.slot).toMatchObject({ slot: 'acme/api@login', session: 'a', live: true, holds: ['acme/api#login'] });
	expect(spike).toMatchObject({ worktree: null, slot: null, ahead: 0 });
	expect(d.unknown_worktrees).toHaveLength(1);
	expect(realpathSync(d.unknown_worktrees[0].path)).toBe(realpathSync(stray));
	expect(d.unknown_worktrees[0]).toMatchObject({ branch: null });
	expect(d.issues.map((i) => [i.issue, i.state])).toEqual([['acme/api#later', 'open'], ['acme/api#login', 'held']]);
	expect((await refusal(() => system.repos.detail('acme/none'))).message).toMatch(/no repo acme\/none/);
});

test('the repo Message Types answer as the registry does', async () => {
	const { system, tmp } = makeSystem();
	clone(join(tmp, 'Development', 'repos', 'acme', 'web'));
	const listed = await system.messaging.send(USER, 'repos', {});
	expect((listed.repos as { repo: string }[]).map((r) => r.repo)).toEqual([API, 'acme/web']);
	expect(await system.messaging.send('acme/api@x', 'repo_add', { repo: 'https://github.com/acme/web' })).toMatchObject({ added: false });
	expect(await system.messaging.send(USER, 'repos', { repo: API })).toMatchObject({ repo: API, branches: [{ name: 'main' }] });
	await expect(system.messaging.send('acme/api@x', 'repo_forget', { repo: 'acme/web' })).rejects.toThrow(/only user/);
	expect(await system.messaging.send(USER, 'repo_forget', { repo: 'acme/web' })).toEqual({ forgot: 'acme/web' });
});

test("only user changes a repo's settings, each value checked by its own rule", async () => {
	const { system } = makeSystem();
	await system.repos.summaries();
	expect(system.bus.repo(API)!.settings).toEqual({ profile: null, landing: null, pre_land: null, post_land: null });
	expect(await system.messaging.send(USER, 'repo_settings', { repo: API, settings: { landing: 'pr' } })).toMatchObject({ repo: API, settings: { landing: 'pr' } });
	expect(system.bus.repo(API)!.settings.landing).toBe('pr');
	expect(await system.messaging.send(USER, 'repo_settings', { repo: API, settings: { landing: null } })).toMatchObject({ settings: { landing: null } });
	await expect(system.messaging.send('acme/api@x', 'repo_settings', { repo: API, settings: { landing: 'push' } })).rejects.toThrow(/only user/);
	await expect(system.messaging.send(USER, 'repo_settings', { repo: API, settings: { landing: 'merge' } })).rejects.toThrow(/landing/);
	await expect(system.messaging.send(USER, 'repo_settings', { repo: API, settings: { colour: 'red' } })).rejects.toThrow(/colour/);
	await expect(system.messaging.send(USER, 'repo_settings', { repo: API, settings: {} })).rejects.toThrow(/at least one setting/);
	await expect(system.messaging.send(USER, 'repo_settings', { repo: 'acme/none', settings: { landing: 'pr' } })).rejects.toThrow(/no repo acme\/none/);
	expect(system.bus.repo(API)!.settings.landing).toBeNull();
});

test('a landing command is one trimmed line of shell, and blank clears it', async () => {
	const { system } = makeSystem();
	await system.repos.summaries();
	await system.messaging.send(USER, 'repo_settings', { repo: API, settings: { pre_land: '  mise run test ', post_land: 'mise run deploy' } });
	expect(system.bus.repo(API)!.settings).toMatchObject({ pre_land: 'mise run test', post_land: 'mise run deploy' });
	await system.messaging.send(USER, 'repo_settings', { repo: API, settings: { pre_land: '   ' } });
	expect(system.bus.repo(API)!.settings).toMatchObject({ pre_land: null, post_land: 'mise run deploy' });
	await expect(system.messaging.send(USER, 'repo_settings', { repo: API, settings: { post_land: 'x'.repeat(2001) } })).rejects.toThrow(/post_land/);
	await expect(system.messaging.send('acme/api@x', 'repo_settings', { repo: API, settings: { pre_land: 'rm -rf /' } })).rejects.toThrow(/only user/);
});

test('the import finds clones under repos/<org>/<repo> without any script, never plain folders or worktrees', async () => {
	const { Repos } = await import('../src/lib/server/repos');
	expect(await new Repos().found(devRoot(tmpPath()))).toEqual(['acme/api']);
	expect(await new Repos().found(join(tmpPath(), 'none'))).toEqual([]);
});

test('a repo is cloned over SSH from GitHub to its place with git alone, once', async () => {
	const { Repos } = await import('../src/lib/server/repos');
	const tmp = tmpPath();
	const remote = join(tmp, 'remotes', 'acme', 'new.git');
	clone(join(tmp, 'seed'));
	execFileSync('git', ['clone', '-q', '--bare', join(tmp, 'seed'), remote]);
	const env = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${join(tmp, 'remotes')}/.insteadOf`, GIT_CONFIG_VALUE_0: 'git@github.com:' };
	Object.assign(process.env, env);
	try {
		const dev = join(tmp, 'Dev');
		const path = await new Repos().clone(dev, 'acme/new');
		expect(path).toBe(join(dev, 'repos', 'acme', 'new'));
		expect(Repos.isClone(path)).toBe(true);
		expect(await new Repos().clone(dev, 'acme/new')).toBe(path);
		mkdirSync(join(dev, 'repos', 'acme', 'plain'));
		await expect(new Repos().clone(dev, 'acme/plain')).rejects.toThrow(/exists but is not a git clone/);
	} finally {
		for (const k of Object.keys(env)) delete process.env[k];
	}
});

test('renaming a repo moves its records, worktrees, conversations, history, and origin to the new name', async () => {
	const { system, tmp, herdr } = makeSystem();
	const claude = join(tmp, 'claude');
	vi.stubEnv('CLAUDE_CONFIG_DIR', claude);
	const checkout = join(tmp, 'Development', 'repos', 'acme', 'api');
	git(checkout, 'remote', 'add', 'origin', 'git@github.com:acme/api.git');
	const wt = join(tmp, 'Development', 'worktrees', 'login', 'acme', 'api');
	git(checkout, 'worktree', 'add', '-q', '-b', 'login', wt);
	const moved = join(tmp, 'Development', 'worktrees', 'login', 'globex', 'api');
	mkdirSync(transcriptsOf(wt), { recursive: true });
	await system.repos.list();
	add(system, 'a', { repo: API, track: 'login', cwd: wt, lead: 'acme/web@login', ended: '2026-11-02T00:00:00+00:00', state: 'stopped' });
	await system.issues.open(USER, 'login', 'Log in', '', API, 'acme/api@login');
	await system.issues.open(USER, 'later', 'Later, after acme/api#login', '', API, null, undefined, ['acme/api#login']);
	system.bus.record('acme/api@login', USER, 'message', { text: 'acme/api#login is done', about: 'acme/api#login' });
	system.landings.changes.add({ repo: API, slot: 'acme/api@login', title: 'Log in', summary: 's', built: 'b', challenges: 'c', about: 'acme/api#login',
		method: 'push', link: 'https://x', pr: null, commit: 'abc1234', commits: 1, revised: false, at: '2026-11-02T00:00:00+00:00' });

	expect(await system.messaging.send(USER, 'repo_rename', { repo: API, to: 'globex/api' })).toEqual({ renamed: 'globex/api', worktrees: 1, conversations: 1, origin: true });

	expect(await system.repos.names()).toEqual(['globex/api']);
	expect(system.bus.repo('globex/api')).toMatchObject({ repo: 'globex/api', path: checkout });
	expect(system.bus.issue('globex/api#login')).toMatchObject({ repo: 'globex/api', holder: 'globex/api@login' });
	expect(system.bus.issue('globex/api#later')).toMatchObject({ title: 'Later, after acme/api#login', blocked_by: ['globex/api#login'] });
	expect(system.bus.issue('acme/api#login')).toBeNull();
	expect(system.bus.session('a')).toMatchObject({ repo: 'globex/api', cwd: moved, lead: 'acme/web@login' });
	expect(system.bus.messages().at(-1)).toMatchObject({ from: 'globex/api@login', body: { text: 'acme/api#login is done', about: 'globex/api#login' } });
	expect(system.landings.changes.page('globex/api').changes).toMatchObject([{ id: 1, repo: 'globex/api', slot: 'globex/api@login' }]);
	expect(system.landings.changes.page(API).changes).toEqual([]);
	expect(realpathSync(git(moved, 'rev-parse', '--show-toplevel'))).toBe(realpathSync(moved));
	expect(existsSync(wt)).toBe(false);
	expect(existsSync(transcriptsOf(moved))).toBe(true);
	expect(git(checkout, 'remote', 'get-url', 'origin')).toBe('git@github.com:globex/api.git');
	expect(herdr.closedWorktrees).toEqual([[checkout, 'login']]);
	vi.unstubAllEnvs();
});

test('only user renames a repo, never while an agent runs in it, nor onto a kept name or a taken worktree', async () => {
	const { system, tmp } = makeSystem();
	clone(join(tmp, 'Development', 'repos', 'acme', 'web'));
	await system.repos.list();
	expect((await refusal(() => system.messaging.send('acme/api@x', 'repo_rename', { repo: API, to: 'globex/api' }))).message).toMatch(/only user/);
	expect((await refusal(() => system.messaging.send(USER, 'repo_rename', { repo: API, to: 'acme/WEB' }))).message).toMatch(/acme\/web is already kept/);
	add(system, 'a', { repo: API, track: 'x' });
	expect((await refusal(() => system.messaging.send(USER, 'repo_rename', { repo: API, to: 'globex/api' }))).message).toMatch(/agents running at acme\/api@x/);
	system.bus.updateSession('a', { ended: '2026-11-02T00:00:00+00:00', state: 'stopped' });
	const checkout = join(tmp, 'Development', 'repos', 'acme', 'api');
	git(checkout, 'worktree', 'add', '-q', '-b', 'login', join(tmp, 'Development', 'worktrees', 'login', 'acme', 'api'));
	mkdirSync(join(tmp, 'Development', 'worktrees', 'login', 'globex', 'api'), { recursive: true });
	expect((await refusal(() => system.messaging.send(USER, 'repo_rename', { repo: API, to: 'globex/api' }))).message).toMatch(/already at .*globex\/api/);
	expect(await system.repos.names()).toEqual([API, 'acme/web']);
});
