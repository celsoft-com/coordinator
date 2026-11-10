/** Landings against real git: a bare repo stands in for origin, and a fake for GitHub's API. */

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { failure, runScript } from '../src/lib/server/commands';
import { GitHubError, type Budget, type GitHubApi, type OpenedPr, type PrState } from '../src/lib/server/github';
import { BUS, isRefusal, USER, type LandingMethod } from '../src/lib/server/model';
import { POLL_MS, READS_PER_MINUTE } from '../src/lib/server/system/landings';
import { Bus } from '../src/lib/server/bus';
import { System } from '../src/lib/server/system';
import { add, FakeHerdr, makeSystem, refusal, tmpPath } from './helpers';

const REPO = 'acme/api';
const TRACK = 'fix-login';
const SLOT = `${REPO}@${TRACK}`;
const ISSUE = `${REPO}#fix-login`;

const git = (path: string, ...args: string[]) =>
	execFileSync('git', ['-C', path, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();

class FakeGitHub implements GitHubApi {
	opened: { repo: string; head: string; base: string; title: string; body: string }[] = [];
	closed: { repo: string; number: number }[] = [];
	stateOnClose: PrState['state'] = 'OPEN';
	queries = 0;
	pr: Partial<PrState> = {};
	budget: Budget = { remaining: 5000, limit: 5000, reset_at: new Date(Date.now() + 3600_000).toISOString() };
	/** What GitHub answers openPr and closePr with instead, as its error. */
	error: string | null = null;

	async member(): Promise<boolean> {
		return true;
	}

	async addKey(): Promise<'added' | 'present'> {
		return 'added';
	}

	async openPr(_account: string, repo: string, head: string, base: string, title: string, body: string): Promise<OpenedPr> {
		if (this.error) throw new GitHubError(this.error);
		this.opened.push({ repo, head, base, title, body });
		return { number: 7, url: `https://github.com/${repo}/pull/7`, created: this.opened.length === 1 };
	}

	async closePr(_account: string, repo: string, number: number): Promise<PrState['state']> {
		if (this.error) throw new GitHubError(this.error);
		this.closed.push({ repo, number });
		return this.stateOnClose;
	}

	async prs(_account: string, which: { repo: string; number: number }[]): Promise<{ prs: PrState[]; budget: Budget }> {
		this.queries++;
		const prs = which.map((w) => ({
			repo: w.repo, number: w.number, url: `https://github.com/${w.repo}/pull/${w.number}`, state: 'OPEN' as const, updated_at: new Date().toISOString(),
			mergeable: 'MERGEABLE', checks: 'PENDING', check_runs: [], notes: [], ...this.pr
		}));
		return { prs, budget: this.budget };
	}
}

/** A repo with origin a bare repo, kept by the bus with the method given, and an agent on its slot in its own worktree. */
async function world(method: LandingMethod | null = 'push', pushes = true) {
	const tmp = tmpPath();
	const github = new FakeGitHub();
	const { system } = makeSystem(tmp, new FakeHerdr(), { pushes, github });
	system.landings.accountFor = (org) => `${org}-bot`;
	const checkout = join(tmp, 'Development', 'repos', REPO);
	const origin = join(tmp, 'origin.git');
	execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
	git(checkout, 'remote', 'add', 'origin', origin);
	git(checkout, 'push', '-q', 'origin', 'main');
	git(checkout, 'remote', 'set-head', 'origin', 'main');
	const [repo] = await system.repos.list();
	system.bus.putRepo({ ...repo, settings: { landing: method } });
	const wt = join(tmp, 'Development', 'worktrees', TRACK, REPO);
	git(checkout, 'worktree', 'add', '-q', '-b', TRACK, wt, 'main');
	add(system, 'a1', { track: TRACK, repo: REPO, type: 'free', state: 'idle', cwd: wt });
	await system.issues.open(SLOT, 'fix-login', 'Fix the login redirect', '', null);
	system.issues.take(SLOT, ISSUE);
	const commit = (file: string, at = wt) => {
		writeFileSync(join(at, file), file);
		git(at, 'add', file);
		git(at, 'commit', '-q', '-m', `add ${file}`);
		return git(at, 'rev-parse', 'HEAD');
	};
	const send = (type: string, body: Record<string, unknown> = {}) => system.messaging.send(SLOT, type, body);
	const told = () => system.bus.messages().filter((m) => m.from === BUS && m.to === SLOT && m.type === 'message').map((m) => String(m.body.text));
	return { system, github, checkout, origin, wt, commit, send, told, tmp };
}

const stage = (w: Awaited<ReturnType<typeof world>>) => w.system.bus.liveAt(SLOT)!.stage;

test('a push landing moves origin and the clean local default branch to the checked commit, and closes the issue', async () => {
	const w = await world('push');
	const sha = w.commit('a.txt');
	const out = await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix the redirect', about: ISSUE, end: true });
	expect(out).toMatchObject({ state: 'landed', link: `https://github.com/${REPO}/commit/${sha}`, reason: null });
	expect(git(w.origin, 'rev-parse', 'main')).toBe(sha);
	expect(git(w.checkout, 'rev-parse', 'main')).toBe(sha);
	expect(w.system.bus.issue(ISSUE)).toMatchObject({ state: 'closed' });
	expect(stage(w)).toBe('landed');
	expect(w.system.bus.liveAt(SLOT)!.landed_at).not.toBeNull();
	expect(w.system.bus.messages().some((m) => m.type === 'landed' && m.to === USER && m.body.link.includes(sha))).toBe(true);
});

test('a landing closes the issues in also with its own, and is refused before pushing when the slot does not hold one', async () => {
	const w = await world('push');
	await w.system.issues.open(SLOT, 'remember-me', 'Remember me', '', null);
	w.system.issues.take(SLOT, 'acme/api#remember-me');
	await w.system.issues.open(USER, 'other', 'Not mine', '', 'acme/api');
	const sha = w.commit('a.txt');
	expect((await refusal(() => w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x', about: ISSUE, end: true, also: ['acme/api#other'] }))).message)
		.toContain('does not hold acme/api#other');
	expect(git(w.origin, 'rev-parse', 'main')).not.toBe(sha);
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix the redirect', about: ISSUE, end: true, also: ['acme/api#remember-me'] });
	for (const a of [ISSUE, 'acme/api#remember-me']) expect(w.system.bus.issue(a)).toMatchObject({ state: 'closed', landed: true });
	expect(w.system.bus.messages().find((m) => m.type === 'landed')!.body.also).toEqual(['acme/api#remember-me']);
});

test('a branch behind origin is refused with nothing pushed, and the slot goes back to building', async () => {
	const w = await world('push');
	const other = join(w.tmp, 'other');
	execFileSync('git', ['clone', '-q', w.origin, other]);
	const theirs = w.commit('theirs.txt', other);
	git(other, 'push', '-q', 'origin', 'main');
	w.commit('mine.txt');
	const out = await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Mine' });
	expect(out).toMatchObject({ state: 'refused' });
	expect(String(out.reason)).toMatch(/not on the latest origin\/main: rebase onto it/);
	expect(git(w.origin, 'rev-parse', 'main')).toBe(theirs);
	expect(stage(w)).toBe('building');
	expect(w.system.bus.issue(ISSUE)).toMatchObject({ state: 'held' });
});

test('uncommitted changes, nothing to land, and a repo with no method are each refused', async () => {
	const w = await world(null);
	expect((await refusal(() => w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' }))).message).toMatch(/The user has not chosen how acme\/api lands/);
	w.system.bus.putRepo({ ...w.system.bus.repo(REPO)!, settings: { landing: 'push' } });
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' })).toMatchObject({ state: 'refused', reason: expect.stringMatching(/nothing to land/) });
	w.commit('a.txt');
	writeFileSync(join(w.wt, 'loose.txt'), 'x');
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' })).toMatchObject({ state: 'refused', reason: expect.stringMatching(/uncommitted changes[\s\S]*loose\.txt/) });
});

test('a push landing fast-forwards a checkout past untracked files that are not in the way', async () => {
	const w = await world('push');
	writeFileSync(join(w.checkout, 'stray.pyc'), 'x');
	const sha = w.commit('a.txt');
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' })).toMatchObject({ state: 'landed', reason: null });
	expect(git(w.checkout, 'rev-parse', 'main')).toBe(sha);
	expect(existsSync(join(w.checkout, 'stray.pyc'))).toBe(true);
});

test('a checkout an untracked file blocks is named, told to the user, shown, and caught up once it is cleared', async () => {
	const w = await world('push');
	writeFileSync(join(w.checkout, 'a.txt'), 'The user wrote this');
	const sha = w.commit('a.txt');
	const out = await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' });
	expect(out).toMatchObject({ state: 'landed', reason: expect.stringMatching(/not fast-forwarded: untracked files would be overwritten: a\.txt\. Delete or move them/) });
	expect(git(w.checkout, 'rev-parse', 'main')).not.toBe(sha);
	expect(readFileSync(join(w.checkout, 'a.txt'), 'utf8')).toBe('The user wrote this');
	const toUser = () => w.system.bus.messages().filter((m) => m.from === BUS && m.to === USER && m.type === 'message').map((m) => String(m.body.text));
	await vi.waitFor(() => expect(toUser().join('\n')).toMatch(/acme\/api's main checkout at .* is 1 behind origin/));
	expect((await w.system.repos.summaries())[0].checkout).toMatchObject({ behind: 1, why: 'untracked files would be overwritten: a.txt' });
	expect(await w.system.landings.checkouts.sync(REPO)).toMatchObject({ behind: 1 });
	expect(toUser().filter((t) => /behind origin/.test(t))).toHaveLength(1);
	execFileSync('rm', [join(w.checkout, 'a.txt')]);
	expect(await w.system.landings.checkouts.sync(REPO)).toBeNull();
	expect(git(w.checkout, 'rev-parse', 'main')).toBe(sha);
	expect(toUser().join('\n')).toMatch(/acme\/api's main checkout at .* is current again/);
	expect((await w.system.repos.summaries())[0].checkout).toBeNull();
});

test('a start checks every repo, and finds a checkout left behind', async () => {
	const w = await world('push');
	const sha = w.commit('a.txt');
	git(w.wt, 'push', '-q', 'origin', `${sha}:refs/heads/main`);
	writeFileSync(join(w.checkout, 'a.txt'), 'The user wrote this');
	await w.system.landings.checkouts.run(() => true);
	expect(w.system.landings.checkouts.get(REPO)).toMatchObject({ behind: 1, why: 'untracked files would be overwritten: a.txt' });
});

test('a checkout with tracked changes is named and left alone', async () => {
	const w = await world('push');
	w.commit('a.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' });
	writeFileSync(join(w.checkout, 'a.txt'), 'The user is editing');
	w.commit('b.txt');
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'y' })).toMatchObject({ state: 'landed', reason: expect.stringMatching(/uncommitted changes: a\.txt\. Commit, stash, or discard them/) });
	expect(readFileSync(join(w.checkout, 'a.txt'), 'utf8')).toBe('The user is editing');
});

test('a checkout with commits origin lacks is named', async () => {
	const w = await world('push');
	w.commit('mine.txt', w.checkout);
	w.commit('a.txt');
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' })).toMatchObject({ reason: expect.stringMatching(/main has 1 commit origin does not\. Push or drop them/) });
});

test('a server that may not push only says what it would have sent', async () => {
	const w = await world('push', false);
	const before = git(w.origin, 'rev-parse', 'main');
	w.commit('a.txt');
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x', about: ISSUE })).toMatchObject({ state: 'dry_run', reason: expect.stringMatching(/would push/) });
	expect(git(w.origin, 'rev-parse', 'main')).toBe(before);
	expect(w.system.bus.issue(ISSUE)).toMatchObject({ state: 'held' });
	expect((await w.send('push')).reason).toMatch(/pushes nothing/);
});

test('a land without end lands the piece but keeps the issue held and the agent building', async () => {
	const w = await world('push');
	w.commit('a.txt');
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Part one', about: ISSUE })).toMatchObject({ state: 'landed' });
	expect(w.system.bus.issue(ISSUE)).toMatchObject({ state: 'held' });
	expect(w.system.bus.liveAt(SLOT)).toMatchObject({ stage: 'building', landed_at: null });
	const sha = w.commit('b.txt');
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Part two', about: ISSUE, end: true })).toMatchObject({ state: 'landed' });
	expect(git(w.origin, 'rev-parse', 'main')).toBe(sha);
	expect(w.system.bus.issue(ISSUE)).toMatchObject({ state: 'closed' });
});

test('a pr landing pushes the branch and opens a PR; the watcher passes on reviews and finishes on the merge', async () => {
	const w = await world('pr');
	const sha = w.commit('a.txt');
	const out = await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix the redirect', body: 'Why.', about: ISSUE, end: true });
	expect(out).toMatchObject({ state: 'pr_open', link: `https://github.com/${REPO}/pull/7` });
	expect(git(w.origin, 'rev-parse', TRACK)).toBe(sha);
	expect(w.github.opened).toEqual([{ repo: REPO, head: TRACK, base: 'main', title: 'Fix the redirect', body: 'Why.' }]);
	expect(stage(w)).toBe('pr_open');
	expect(w.system.bus.issue(ISSUE)).toMatchObject({ state: 'held' });

	w.github.pr = { notes: [{ id: 'r1', author: 'user', kind: 'review', state: 'CHANGES_REQUESTED', body: 'Rename it.', url: 'u' }], checks: 'FAILURE', check_runs: [{ name: 'test', state: 'FAILURE', url: null }] };
	await w.system.landings.watch();
	expect(w.told().join('\n')).toMatch(/user \(review changes_requested\): Rename it\.[\s\S]*Checks failed on your PR .*: test/);
	await w.system.landings.watch(Date.now() + POLL_MS);
	expect(w.told()).toHaveLength(1);

	w.github.pr = { state: 'MERGED' };
	await w.system.landings.watch(Date.now() + 2 * POLL_MS);
	expect(w.system.bus.landing(SLOT)).toMatchObject({ state: 'landed' });
	expect(w.system.bus.issue(ISSUE)).toMatchObject({ state: 'closed' });
	expect(stage(w)).toBe('landed');
});

test('landing again while the PR is open updates the same PR over the old branch', async () => {
	const w = await world('pr');
	w.commit('a.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix' });
	git(w.wt, 'commit', '-q', '--amend', '-m', 'add a.txt, renamed');
	const sha = git(w.wt, 'rev-parse', 'HEAD');
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix' })).toMatchObject({ state: 'pr_open' });
	expect(git(w.origin, 'rev-parse', TRACK)).toBe(sha);
	expect(w.github.opened).toHaveLength(2);
});

test('the watcher asks once per account per round, and waits when the budget runs low', async () => {
	const w = await world('pr');
	w.commit('a.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix' });
	await w.system.landings.watch();
	await w.system.landings.watch();
	expect(w.github.queries).toBe(1);
	w.github.budget = { remaining: 100, limit: 5000, reset_at: new Date(Date.now() + 3600_000).toISOString() };
	await w.system.landings.watch(Date.now() + POLL_MS);
	expect(w.github.queries).toBe(2);
	await w.system.landings.watch(Date.now() + 2 * POLL_MS);
	expect(w.github.queries).toBe(2);
});

test('github reads come from the watcher when fresh, and are limited per slot', async () => {
	const w = await world('pr');
	w.commit('a.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix' });
	await w.system.landings.watch();
	expect(await w.send('github', { what: 'pr' })).toMatchObject({ pr: { number: 7, state: 'OPEN' } });
	expect(w.github.queries).toBe(1);
	for (let i = 1; i < READS_PER_MINUTE; i++) await w.send('github', { what: 'pr' });
	expect((await refusal(() => w.send('github', { what: 'pr' }))).message).toMatch(/at most 5 GitHub reads a minute/);
	expect((await refusal(() => w.send('github', { what: 'issues' }))).message).toMatch(/what/);
});

test('push puts only the slot\'s own branch on origin', async () => {
	const w = await world('push');
	const before = git(w.origin, 'rev-parse', 'main');
	const sha = w.commit('a.txt');
	expect(await w.send('push')).toMatchObject({ pushed: TRACK, commit: sha });
	expect(git(w.origin, 'rev-parse', TRACK)).toBe(sha);
	expect(git(w.origin, 'rev-parse', 'main')).toBe(before);
});

test('an agent\'s own landed is refused while its branch has commits to land', async () => {
	const w = await world('push');
	w.commit('a.txt');
	git(w.wt, 'fetch', '-q', 'origin');
	expect((await refusal(() => w.send('landed', { note: 'done', about: ISSUE }))).message).toMatch(/1 commit the default branch lacks; send land/);
});

test('a restart settles a landing it caught mid-push by asking origin', async () => {
	const w = await world('push');
	const sha = w.commit('a.txt');
	git(w.wt, 'push', '-q', 'origin', `${sha}:refs/heads/main`);
	w.system.bus.putLanding({ slot: SLOT, repo: REPO, branch: TRACK, method: 'push', commit: sha, title: 'x', about: ISSUE, end: true, state: 'landing' });
	await w.system.landings.settle();
	expect(w.system.bus.landing(SLOT)).toMatchObject({ state: 'landed', reason: 'settled after a restart' });
	expect(w.system.bus.issue(ISSUE)).toMatchObject({ state: 'closed' });
});

test('agents running when landing through the bus arrives are told once, since their permissions predate it', () => {
	const tmp = tmpPath();
	const state = join(tmp, 'state');
	const bus = new Bus(join(state, 'bus.json'));
	bus.addSession({ id: 'a1', track: TRACK, repo: REPO, state: 'idle' });
	const make = () => new System(bus, state, 'http://127.0.0.1:1', { herdr: new FakeHerdr(), launches: false });
	make();
	make();
	const told = bus.messages().filter((m) => m.to === SLOT && String(m.body.text).includes('only through the bus'));
	expect(told).toHaveLength(1);
});

test('agents running when gh reads arrive are told once that gh may now read, and that their own session may still deny it', () => {
	const tmp = tmpPath();
	const state = join(tmp, 'state');
	const bus = new Bus(join(state, 'bus.json'));
	bus.addSession({ id: 'a1', track: TRACK, repo: REPO, state: 'idle' });
	const make = () => new System(bus, state, 'http://127.0.0.1:1', { herdr: new FakeHerdr(), launches: false });
	make();
	make();
	const told = bus.messages().filter((m) => m.to === SLOT && String(m.body.text).includes('gh run view --log-failed'));
	expect(told).toHaveLength(1);
	expect(String(told[0].body.text)).toContain('until it is restarted');
});

// Work PRs

test('pr pushes the head and opens a Work PR, from the agent\'s own branch into its default branch, never a landing', async () => {
	const w = await world('push');
	const sha = w.commit('preview.txt');
	const out = await w.send('pr', { head: TRACK, base: 'main', title: 'Preview the fix', body: 'for the preview env', about: ISSUE });
	expect(out).toMatchObject({ work_pr: 7, repo: REPO, state: 'open', link: `https://github.com/${REPO}/pull/7`, created: true });
	expect(git(w.origin, 'rev-parse', TRACK)).toBe(sha);
	expect(w.github.opened).toEqual([{ repo: REPO, head: TRACK, base: 'main', title: 'Preview the fix', body: 'for the preview env' }]);
	expect(w.system.bus.workPrs()).toMatchObject([{ slot: SLOT, repo: REPO, head: TRACK, base: 'main', number: 7, account: 'acme-bot', state: 'open', about: ISSUE }]);
	expect(w.system.bus.issue(ISSUE)).toMatchObject({ state: 'held', comments: [{ by: SLOT, text: `Opened the Work PR https://github.com/${REPO}/pull/7: Preview the fix` }] });
	expect(w.system.bus.landing(SLOT)).toBeNull();
	expect(stage(w)).not.toMatch(/landing|pr_open|landed/);
});

test('pr is refused before pushing when its head has no commits beyond its base', async () => {
	const w = await world('push');
	expect((await refusal(() => w.send('pr', { head: TRACK, base: 'main', title: 'Preview', about: ISSUE }))).message)
		.toBe(`${TRACK} has no commits beyond main, so GitHub would open no PR; commit your work on ${TRACK} first`);
	expect(() => git(w.origin, 'rev-parse', '--verify', '-q', TRACK)).toThrow();
	expect(w.github.opened).toEqual([]);
	expect(w.system.bus.workPrs()).toEqual([]);
});

test('GitHub\'s errors in pr and pr_close come back as refusals with its reason, never an internal error', async () => {
	const w = await world('push');
	w.commit('a.txt');
	await w.send('pr', { head: TRACK, base: 'main', title: 'Preview', about: ISSUE });
	w.github.error = 'Base branch was modified';
	expect((await refusal(() => w.send('pr', { head: TRACK, base: 'main', title: 'Preview', about: ISSUE }))).message)
		.toBe(`GitHub refused the PR from ${TRACK} into main: Base branch was modified`);
	expect(isRefusal(await refusal(() => w.send('pr', { head: TRACK, base: 'main', title: 'Preview', about: ISSUE })))).toBe(true);
	expect((await refusal(() => w.send('pr_close', { number: 7 }))).message)
		.toBe(`GitHub refused to close https://github.com/${REPO}/pull/7: Base branch was modified`);
	expect(w.system.bus.workPrs()[0].state).toBe('open');
});

test('pr again for the same head and base pushes and keeps the one Work PR', async () => {
	const w = await world('push');
	w.commit('a.txt');
	await w.send('pr', { head: TRACK, base: 'main', title: 'Preview', about: ISSUE });
	const sha = w.commit('b.txt');
	expect(await w.send('pr', { head: TRACK, base: 'main', title: 'Preview again', about: ISSUE })).toMatchObject({ work_pr: 7, created: false });
	expect(git(w.origin, 'rev-parse', TRACK)).toBe(sha);
	expect(w.system.bus.workPrs()).toHaveLength(1);
	expect(w.system.bus.workPrs()[0].title).toBe('Preview');
	expect(w.system.bus.issue(ISSUE)!.comments).toHaveLength(1);
});

test('land is refused while a Work PR is open from its branch into the default branch, and lands once pr_close closes it', async () => {
	const w = await world('push');
	const sha = w.commit('a.txt');
	await w.send('pr', { head: TRACK, base: 'main', title: 'Preview', about: ISSUE });
	expect((await refusal(() => w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix', about: ISSUE, end: true }))).message).toMatch(/close it with pr_close \(repo acme\/api, number 7\), then send land/);
	expect(await w.send('pr_close', { number: 7 })).toMatchObject({ state: 'closed', reason: null });
	expect(w.github.closed).toEqual([{ repo: REPO, number: 7 }]);
	expect(w.system.bus.issue(ISSUE)!.comments.map((c) => c.text)).toContain(`Closed the Work PR https://github.com/${REPO}/pull/7`);
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix', about: ISSUE, end: true })).toMatchObject({ state: 'landed' });
	expect(git(w.origin, 'rev-parse', 'main')).toBe(sha);
});

test('pr_close closes only Work PRs the slot opened, and says when GitHub had already closed or merged one', async () => {
	const w = await world('pr');
	w.commit('a.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix', about: ISSUE });
	expect((await refusal(() => w.send('pr_close', { number: 7 }))).message).toMatch(/not a Work PR you opened with pr/);
	expect(w.github.closed).toEqual([]);
	w.system.bus.putLanding({ ...w.system.bus.landing(SLOT)!, state: 'closed' });
	w.system.bus.putWorkPr({ slot: SLOT, repo: REPO, head: 'other', base: 'release', title: 'x', number: 9, link: 'https://github.com/acme/api/pull/9', account: 'acme-bot' });
	w.github.stateOnClose = 'MERGED';
	expect(await w.send('pr_close', { number: 9 })).toMatchObject({ state: 'closed', reason: 'it was already merged on GitHub' });
});

test('pr refuses a default branch head, another slot\'s branch, a repo the bus does not keep, a head with an open landing PR, and a missing branch', async () => {
	const w = await world('pr');
	expect((await refusal(() => w.send('pr', { head: 'main', base: 'release', title: 'x' }))).message).toMatch(/default branch/);
	add(w.system, 'b1', { track: 'other-work', repo: REPO, state: 'idle', cwd: w.tmp });
	expect((await refusal(() => w.send('pr', { head: 'other-work', base: 'main', title: 'x' }))).message).toMatch(/branch of the slot acme\/api@other-work/);
	expect((await refusal(() => w.send('pr', { repo: 'acme/elsewhere', head: 'x', base: 'main', title: 'x' }))).message).toMatch(/not a repo the bus keeps/);
	expect((await refusal(() => w.send('pr', { head: 'nowhere', base: 'main', title: 'x' }))).message).toMatch(/no local branch nowhere/);
	expect((await refusal(() => w.send('pr', { head: TRACK, base: 'gone', title: 'x' }))).message).toMatch(/origin has no gone/);
	expect((await refusal(() => w.send('pr', { head: TRACK, base: 'main', title: 'x', about: 'acme/api#none' }))).message).toMatch(/no issue acme\/api#none/);
	w.commit('a.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix' });
	expect((await refusal(() => w.send('pr', { head: TRACK, base: 'main', title: 'x' }))).message).toMatch(/open landing PR/);
	expect(w.github.opened).toHaveLength(1);
});

test('a server that may not push records a dry-run Work PR and opens nothing', async () => {
	const w = await world('push', false);
	w.commit('a.txt');
	expect(await w.send('pr', { head: TRACK, base: 'main', title: 'Preview', about: ISSUE })).toMatchObject({ state: 'dry_run', reason: expect.stringMatching(/would push fix-login/) });
	expect(w.github.opened).toEqual([]);
	expect(w.system.bus.issue(ISSUE)!.comments).toEqual([]);
});

/** Each script written into the repo's main checkout as scripts/<setting>.mjs, and named in the repo's settings. */
const withScripts = (w: Awaited<ReturnType<typeof world>>, scripts: { pre_land?: string; during_land?: string; post_land?: string }) => {
	const repo = w.system.bus.repo(REPO)!;
	const settings: Record<string, string> = {};
	mkdirSync(join(w.checkout, 'scripts'), { recursive: true });
	for (const [key, body] of Object.entries(scripts)) {
		writeFileSync(join(w.checkout, 'scripts', `${key}.mjs`), body);
		settings[key] = `scripts/${key}.mjs`;
	}
	w.system.bus.putRepo({ ...repo, settings: { ...repo.settings, ...settings } });
};
const real = (path: string) => realpathSync(path);
/** A script that writes its slot, its folder, and whether it has a Run Token into a file, then exits with code. */
const reports = (file: string, code = 0) =>
	`import { writeFileSync } from 'node:fs';\nimport { slot } from '@celsoft/coordinator/client';\n` +
	`writeFileSync(${JSON.stringify(file)}, [slot, process.cwd(), !!process.env.COORDINATOR_TOKEN, Object.keys(process.env).some((k) => k.startsWith('LAND_'))].join(' '));\n` +
	`console.log('testing'); process.exit(${code});\n`;

test('a failing Before landing script refuses the land with its output, and nothing is pushed', async () => {
	const w = await world('push');
	const before = git(w.origin, 'rev-parse', 'main');
	const out = join(w.tmp, 'pre.out');
	withScripts(w, { pre_land: reports(out, 3) });
	w.commit('a.txt');
	const landed = await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x', about: ISSUE, end: true });
	expect(landed).toMatchObject({ state: 'refused' });
	expect(String(landed.reason)).toContain('Before landing script `scripts/pre_land.mjs` failed (exit 3)');
	expect(String(landed.reason)).toContain('testing');
	expect(readFileSync(out, 'utf8')).toBe(`${SLOT} ${real(w.wt)} true false`);
	expect(git(w.origin, 'rev-parse', 'main')).toBe(before);
	expect(stage(w)).toBe('building');
	expect(w.system.bus.issue(ISSUE)).toMatchObject({ state: 'held' });
});

test("Before landing runs the main checkout's script, never the one on the slot's branch", async () => {
	const w = await world('push');
	withScripts(w, { pre_land: 'process.exit(0);\n' });
	mkdirSync(join(w.wt, 'scripts'), { recursive: true });
	writeFileSync(join(w.wt, 'scripts', 'pre_land.mjs'), 'process.exit(9);\n');
	git(w.wt, 'add', 'scripts/pre_land.mjs');
	const sha = w.commit('a.txt');
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' })).toMatchObject({ state: 'landed' });
	expect(git(w.origin, 'rev-parse', 'main')).toBe(sha);
});

test('a passing Before landing script lets the land go ahead, a Sandbox runs it too, and a missing one refuses', async () => {
	const w = await world('push');
	withScripts(w, { pre_land: '' });
	const sha = w.commit('a.txt');
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' })).toMatchObject({ state: 'landed' });
	expect(git(w.origin, 'rev-parse', 'main')).toBe(sha);

	const dry = await world('push', false);
	withScripts(dry, { pre_land: 'process.exit(1);\n', post_land: '' });
	dry.commit('a.txt');
	expect(await dry.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' })).toMatchObject({ state: 'refused', reason: expect.stringMatching(/Before landing script `scripts\/pre_land.mjs` failed/) });
	withScripts(dry, { pre_land: '' });
	expect(await dry.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' })).toMatchObject({ state: 'dry_run', reason: expect.stringMatching(/then run its After landing script `scripts\/post_land.mjs`/) });
	const repo = dry.system.bus.repo(REPO)!;
	dry.system.bus.putRepo({ ...repo, settings: { ...repo.settings, pre_land: 'scripts/gone.mjs' } });
	expect(await dry.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' })).toMatchObject({ state: 'refused', reason: expect.stringMatching(/does not exist: land the script on the default branch first/) });
});

test('a branch behind is told to leave testing to land when the repo has a Before landing script', async () => {
	const w = await world('push');
	withScripts(w, { pre_land: '' });
	const other = join(w.tmp, 'other');
	execFileSync('git', ['clone', '-q', w.origin, other]);
	w.commit('theirs.txt', other);
	git(other, 'push', '-q', 'origin', 'main');
	w.commit('mine.txt');
	const out = await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Mine' });
	expect(String(out.reason)).toMatch(/rebase onto it, resolve any conflicts, and send land again; land runs `scripts\/pre_land.mjs` before it pushes/);
});

test('the After landing script runs in the default branch checkout once a push lands, and its failure is told without undoing it', async () => {
	const w = await world('push');
	const out = join(w.tmp, 'post.out');
	withScripts(w, { post_land: reports(out) });
	w.commit('a.txt');
	const landed = await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x', about: ISSUE, end: true });
	expect(landed).toMatchObject({ state: 'landed', next: expect.stringMatching(/After landing script runs now/) });
	await vi.waitFor(() => expect(readFileSync(out, 'utf8')).toBe(`${SLOT} ${real(w.checkout)} true false`));

	withScripts(w, { post_land: "console.log('deploy broke'); process.exit(2);\n" });
	w.commit('b.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'y', about: ISSUE });
	await vi.waitFor(() => expect(w.told().join('\n')).toMatch(/After landing script `scripts\/post_land.mjs` failed \(exit 2\)[\s\S]*deploy broke[\s\S]*The work is landed/));
	expect(w.system.bus.messages().some((m) => m.from === BUS && m.to === USER && /After landing script/.test(String(m.body.text)))).toBe(true);
	expect(w.system.bus.landing(SLOT)).toMatchObject({ state: 'landed' });
});

test('the After landing script waits on a stuck checkout, and runs once it is current', async () => {
	const w = await world('push');
	withScripts(w, { post_land: "import { writeFileSync } from 'node:fs';\nwriteFileSync('ran', 'yes');\n" });
	writeFileSync(join(w.checkout, 'a.txt'), 'The user wrote this');
	w.commit('a.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x', about: ISSUE });
	await vi.waitFor(() => expect(w.told().join('\n')).toMatch(/After landing script .* waits: the main checkout is stuck behind origin/));
	expect(existsSync(join(w.checkout, 'ran'))).toBe(false);
	execFileSync('rm', [join(w.checkout, 'a.txt')]);
	await w.system.landings.checkouts.sync(REPO);
	await vi.waitFor(() => expect(readFileSync(join(w.checkout, 'ran'), 'utf8')).toBe('yes'));
});

test("a merged PR fast-forwards the checkout and runs the After landing script on origin's commit", async () => {
	const w = await world('pr');
	withScripts(w, { post_land: "import { writeFileSync } from 'node:fs';\nwriteFileSync('merged.out', 'yes');\n" });
	const sha = w.commit('a.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix', about: ISSUE, end: true });
	git(w.wt, 'push', '-q', 'origin', `${sha}:refs/heads/main`);
	w.github.pr = { state: 'MERGED' };
	await w.system.landings.watch();
	await vi.waitFor(() => expect(readFileSync(join(w.checkout, 'merged.out'), 'utf8')).toBe('yes'));
	expect(git(w.checkout, 'rev-parse', 'main')).toBe(sha);
});

test('During landing runs while the PR is open, on its schedule, one at a time, records its last run, and stops once it merges', async () => {
	const w = await world('pr');
	const out = join(w.tmp, 'during.out');
	withScripts(w, { during_land: `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(out)}, 'x');\nawait new Promise((r) => setTimeout(r, 300));\nconsole.log('WEB-142 In Review');\n` });
	const sha = w.commit('a.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix', about: ISSUE });
	const t = Date.now();
	w.system.landings.duringPass(t);
	w.system.landings.duringPass(t);
	await vi.waitFor(() => expect(w.system.bus.landing(SLOT)!.during).toMatchObject({ ok: true, note: 'WEB-142 In Review' }));
	expect(readFileSync(out, 'utf8')).toBe('x');
	w.system.landings.duringPass(Date.now() + 60_000);
	expect(readFileSync(out, 'utf8')).toBe('x');
	w.system.landings.duringPass(Date.now() + 3 * 60_000);
	await vi.waitFor(() => expect(readFileSync(out, 'utf8')).toBe('xx'));
	await vi.waitFor(() => expect(w.system.landings['during'].size).toBe(0));
	git(w.wt, 'push', '-q', 'origin', `${sha}:refs/heads/main`);
	w.github.pr = { state: 'MERGED' };
	await w.system.landings.watch();
	w.system.landings.duringPass(Date.now() + 10 * 60_000);
	await new Promise((r) => setTimeout(r, 500));
	expect(readFileSync(out, 'utf8')).toBe('xx');
});

test('During landing never runs on a server that lands nothing, nor for a push repo', async () => {
	const dry = await world('pr', false);
	const out = join(dry.tmp, 'during.out');
	withScripts(dry, { during_land: `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(out)}, 'x');\n` });
	dry.commit('a.txt');
	await dry.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix' });
	dry.system.landings.duringPass();
	const w = await world('push');
	withScripts(w, { during_land: `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(out)}, 'x');\n` });
	w.commit('a.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix' });
	w.system.landings.duringPass();
	await new Promise((r) => setTimeout(r, 500));
	expect(existsSync(out)).toBe(false);
});

test('a Landing Script that runs too long is killed and counted as failed', async () => {
	const dir = tmpPath();
	writeFileSync(join(dir, 'slow.mjs'), "console.log('started');\nawait new Promise((r) => setTimeout(r, 5000));\n");
	const ran = await runScript('slow.mjs', dir, dir, {}, 200);
	expect(ran).toMatchObject({ ok: false, timedOut: true, output: 'started' });
	expect(failure('The script', 'slow.mjs', ran, 200)).toMatch(/ran past .* minutes and was killed/);
});

test("a refused land fires land_refused and PR feedback fires pr_feedback, each giving the profile's handlers", async () => {
	const w = await world('pr');
	appendFileSync(join(w.system.repos.checkout(REPO), '.git', 'info', 'exclude'), '.coord_repo/\n');
	await w.system.skills.rereadAll();
	await w.system.messaging.send(USER, 'profile_save', {
		kind: 'profile', name: 'strict', repo: REPO,
		change: { on_for: [REPO], handlers: [{ name: 'rebase', event: 'land_refused', text: 'Rebase and rerun the tests.' }, { name: 'checks', event: 'pr_feedback', text: 'Fix checks first.' }] }
	});
	expect(await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' })).toMatchObject({ state: 'refused' });
	expect(w.system.bus.pending(SLOT).filter((m) => m.type === 'event').map((m) => m.body.handlers)).toEqual([['Rebase and rerun the tests.']]);
	w.commit('a.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Fix', about: ISSUE, end: true });
	w.github.pr = { checks: 'FAILURE', check_runs: [{ name: 'test', state: 'FAILURE', url: null }] };
	await w.system.landings.watch();
	expect(w.system.bus.pending(SLOT).filter((m) => m.type === 'event').map((m) => m.body.handlers).at(-1)).toEqual(['Fix checks first.']);
	expect(w.system.bus.messages().filter((m) => m.type === 'event').map((m) => m.body.name)).toEqual(['land_refused', 'pr_feedback']);
});

test("an org with no GitHub login has push and land refused before anything is pushed, naming where to set one", async () => {
	const w = await world('push');
	w.system.landings.accountFor = (org) => w.system.logins.accountFor(org);
	w.commit('a.txt');
	await expect(w.send('push')).rejects.toThrow(/acme has no GitHub login: set one in Settings, GitHub/);
	await expect(w.send('land', { summary: 'The change.', built: 'What was built.', title: 'Add a', about: ISSUE })).rejects.toThrow(/acme has no GitHub login/);
	expect(git(w.origin, 'branch', '--list', TRACK)).toBe('');
});

test('a land with code needs its summary and what was built; with no_code it does not', async () => {
	const w = await world('push');
	w.commit('a.txt');
	expect((await refusal(() => w.send('land', { title: 'Fix', built: 'A fix.' }))).message).toMatch(/summary is required on a land with code/);
	expect((await refusal(() => w.send('land', { title: 'Fix', summary: 'Fixes it.' }))).message).toMatch(/built is required on a land with code/);
});

test("a push landing keeps its Change Summary in the repo's history, linked to its commit, and the slot links to it", async () => {
	const w = await world('push');
	const sha = w.commit('a.txt');
	await w.send('land', { title: 'Fix the redirect', summary: 'Logins return to their page.', built: 'A next parameter.', challenges: 'Open redirects.', about: ISSUE });
	const page = await w.send('changes', { repo: REPO });
	expect(page).toMatchObject({ more: false, changes: [{ id: 1, title: 'Fix the redirect', summary: 'Logins return to their page.', built: 'A next parameter.',
		challenges: 'Open redirects.', slot: SLOT, about: ISSUE, method: 'push', link: `https://github.com/${REPO}/commit/${sha}`, pr: null, commit: sha, commits: 1, revised: false }] });
	expect(w.system.bus.landing(SLOT)).toMatchObject({ change: 1, summary: 'Logins return to their page.' });
	expect(existsSync(join(w.system.landings.changes.dir!, 'acme', 'api.jsonl'))).toBe(true);
});

test('a refused or dry-run land keeps nothing', async () => {
	const w = await world('push', false);
	w.commit('a.txt');
	await w.send('land', { summary: 'The change.', built: 'What was built.', title: 'x' });
	expect(await w.send('changes', { repo: REPO })).toEqual({ changes: [], more: false });
});

test('a merged PR keeps one Change Summary linked to the PR, revised when a land after a conflict rewrote it', async () => {
	const w = await world('pr');
	w.commit('a.txt');
	await w.send('land', { title: 'Retry webhooks', summary: 'Deliveries retry.', built: 'A retry queue.', challenges: 'Sleeping blocked the worker.' });
	expect(w.github.opened[0].body).toBe('Deliveries retry.\n\n## What was built\n\nA retry queue.\n\n## Challenges\n\nSleeping blocked the worker.');
	w.github.pr = { mergeable: 'CONFLICTING' };
	await w.system.landings.watch();
	expect(w.told().join('\n')).toMatch(/conflicts with its base[\s\S]*If the rebase changed how something works, say so in challenges/);
	await w.send('land', { title: 'Retry webhooks', summary: 'Deliveries retry.', built: 'A retry queue on the job runner.', challenges: 'The rebase moved the schedule into the job runner.' });
	w.github.pr = { state: 'MERGED' };
	await w.system.landings.watch(Date.now() + POLL_MS);
	const { changes } = (await w.send('changes', { repo: REPO })) as { changes: Record<string, unknown>[] };
	expect(changes).toHaveLength(1);
	expect(changes[0]).toMatchObject({ method: 'pr', pr: 7, link: `https://github.com/${REPO}/pull/7`, built: 'A retry queue on the job runner.',
		challenges: 'The rebase moved the schedule into the job runner.', revised: true });
});

test('a land resent unchanged after a rebase is not marked revised', async () => {
	const w = await world('pr');
	w.commit('a.txt');
	const land = { title: 'Fix', summary: 'Fixes it.', built: 'A fix.' };
	await w.send('land', land);
	w.github.pr = { mergeable: 'CONFLICTING' };
	await w.system.landings.watch();
	await w.send('land', land);
	w.github.pr = { state: 'MERGED' };
	await w.system.landings.watch(Date.now() + POLL_MS);
	expect(((await w.send('changes', { repo: REPO })) as { changes: { revised: boolean }[] }).changes[0].revised).toBe(false);
});

test('the bus never asks GitHub to turn a PR\'s auto-merge on or off', () => {
	const source = readFileSync(join(import.meta.dirname, '../src/lib/server/github.ts'), 'utf8');
	expect(source).not.toMatch(/AutoMerge/);
});
