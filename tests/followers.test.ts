import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { fateOk, followerFate } from '../src/lib/followers';
import { briefing } from '../src/lib/server/leads';
import { USER } from '../src/lib/server/model';
import { FOLLOWERS, LANDED } from '../src/lib/server/stages';
import { add, clone, makeSystem, refusal } from './helpers';

const LEAD = 'acme/api@t';

function team() {
	const made = makeSystem();
	const dev = made.system.config.developmentPath();
	for (const r of ['web', 'ops']) clone(join(dev, 'repos', 'acme', r));
	add(made.system, 'lead', { repo: 'acme/api', track: 't', pane: 'w1:p1', state: 'idle', type: 'free' });
	return { ...made, dev };
}

test('the shared rules say what a follower repo gets on the lead track', () => {
	const leads: Record<string, string | null> = { 'acme/api@t': null, 'acme/web@t': null, 'acme/ops@t': 'acme/x@t', 'acme/x@t': 'acme/ops@t' };
	const leadOf = (s: string) => leads[s];
	expect(followerFate('acme/api', LEAD, leadOf).kind).toBe('own');
	expect(followerFate('acme/new', LEAD, leadOf)).toMatchObject({ kind: 'new', slot: 'acme/new@t' });
	expect(followerFate('acme/web', LEAD, leadOf).kind).toBe('existing');
	expect(followerFate('acme/ops', LEAD, leadOf)).toMatchObject({ kind: 'led', lead: 'acme/x@t' });
	expect(followerFate('acme/web', 'acme/api@t', (s) => (s === 'acme/api@t' ? 'acme/web@t' : s === 'acme/web@t' ? null : undefined)).kind).toBe('loop');
	expect(fateOk({ repo: 'a/b', slot: 'a/b@t', kind: 'existing', lead: null }, false)).toBe(false);
	expect(fateOk({ repo: 'a/b', slot: 'a/b@t', kind: 'existing', lead: null }, true)).toBe(true);
});

test('user adds a follower repo: a new agent on the lead track, its lead set, told to introduce itself, and the lead briefed', async () => {
	const { system } = team();
	const out = await system.messaging.send(USER, 'follower', { lead: LEAD, repo: 'acme/web' });
	expect(out.followers).toEqual([{ repo: 'acme/web', slot: 'acme/web@t', outcome: 'started' }]);
	const f = system.bus.liveAt('acme/web@t')!;
	expect(f.lead).toBe(LEAD);
	expect(f.task).toMatch(/You follow acme\/api@t\. First introduce yourself to your lead/);
	expect(system.bus.session('lead').prompts).toEqual([briefing('acme/web@t')]);
	const again = await system.messaging.send(USER, 'follower', { lead: LEAD, repo: 'acme/web' });
	expect(again.followers).toMatchObject([{ outcome: 'follows' }]);
});

test('an existing slot follows only with existing; a slot led elsewhere, its own repo, or an unkept repo are refused and nothing changes', async () => {
	const { system } = team();
	add(system, 'web', { repo: 'acme/web', track: 't', state: 'idle', pane: 'w3:p1' });
	expect((await refusal(() => system.messaging.send(USER, 'follower', { lead: LEAD, repo: 'acme/web' }))).message).toMatch(/already exists.*existing: true/);
	expect(system.bus.session('web').lead).toBeNull();
	await system.messaging.send(USER, 'follower', { lead: LEAD, repo: 'acme/web', existing: true });
	expect(system.bus.session('web').lead).toBe(LEAD);
	expect(system.bus.session('web').prompts[0]).toMatch(/introduce yourself/);
	add(system, 'ops', { repo: 'acme/ops', track: 't', state: 'idle', lead: 'acme/web@t' });
	expect((await refusal(() => system.messaging.send(USER, 'follower', { lead: LEAD, repo: 'acme/ops', existing: true }))).message).toMatch(/led by acme\/web@t/);
	expect((await refusal(() => system.messaging.send(USER, 'follower', { lead: LEAD, repo: 'acme/api' }))).message).toMatch(/own repo/);
	expect((await refusal(() => system.messaging.send(USER, 'follower', { lead: LEAD, repo: 'acme/nope' }))).message).toMatch(/acme\/nope/);
	expect((await refusal(() => system.messaging.send(USER, 'follower', { lead: 'acme/api@zzz', repo: 'acme/web' }))).message).toMatch(/no record/);
});

test('a worktree the bus does not know is adopted as the follower only with existing', async () => {
	const { system, dev } = team();
	const web = join(dev, 'repos', 'acme', 'web');
	const wt = system.launcher.worktree('acme/web', 't');
	execFileSync('git', ['-C', web, 'worktree', 'add', '-q', '-b', 't', wt]);
	expect((await refusal(() => system.messaging.send(USER, 'follower', { lead: LEAD, repo: 'acme/web' }))).message).toMatch(/worktree is already/);
	const out = await system.messaging.send(USER, 'follower', { lead: LEAD, repo: 'acme/web', existing: true });
	expect(out.followers).toMatchObject([{ outcome: 'adopted' }]);
	expect(system.bus.latestAt('acme/web@t')).toMatchObject({ adopted: true, lead: LEAD });
});

test('a lead agent asks for its own follower; the user approves or declines it, and only they answer', async () => {
	const { system } = team();
	expect((await refusal(() => system.messaging.send('acme/web@x', 'follower', { lead: LEAD, repo: 'acme/web' }))).message).toMatch(/own slot/);
	const asked = await system.messaging.send(LEAD, 'follower', { lead: LEAD, repo: 'acme/web', task: 'Build the web half' });
	expect(system.bus.liveAt('acme/web@t')).toBeNull();
	expect(system.bus.pending(USER).at(-1)?.body.text).toMatch(/asks for acme\/web as its follower/);
	expect((await refusal(() => system.messaging.send(LEAD, 'follower', { lead: LEAD, repo: 'acme/web' }))).message).toMatch(/already asked/);
	expect((await refusal(() => system.messaging.send(LEAD, 'follower_answer', { request: asked.requested, approve: true }))).message).toMatch(/only user/);
	const ok = await system.messaging.send(USER, 'follower_answer', { request: asked.requested, approve: true });
	expect(ok.followers).toMatchObject([{ outcome: 'started' }]);
	expect(system.bus.liveAt('acme/web@t')!.task).toMatch(/^Build the web half/);
	expect(system.bus.pending(LEAD).at(-1)?.body.text).toMatch(/The user approved/);
	const second = await system.messaging.send(LEAD, 'follower', { lead: LEAD, repo: 'acme/ops' });
	await system.messaging.send(USER, 'follower_answer', { request: second.requested, approve: false, note: 'not yet' });
	expect(system.bus.liveAt('acme/ops@t')).toBeNull();
	expect(system.bus.pending(LEAD).at(-1)?.body.text).toMatch(/declined.*not yet/);
	expect((await refusal(() => system.messaging.send(USER, 'follower_answer', { request: second.requested, approve: true }))).message).toMatch(/already declined/);
});

test("only user sets an issue's follower repos: kept, not its own repo, each once", async () => {
	const { system } = team();
	await system.issues.open(USER, 'login', 'Fix login', '', 'acme/api');
	expect((await refusal(() => system.messaging.send(LEAD, 'issue_followers', { issue: 'acme/api#login', repos: ['acme/web'] }))).message).toMatch(/only user/);
	expect((await refusal(() => system.messaging.send(USER, 'issue_followers', { issue: 'acme/api#login', repos: ['acme/api'] }))).message).toMatch(/own repo/);
	expect((await refusal(() => system.messaging.send(USER, 'issue_followers', { issue: 'acme/api#login', repos: ['acme/web', 'acme/web'] }))).message).toMatch(/once/);
	expect((await system.messaging.send(USER, 'issue_followers', { issue: 'acme/api#login', repos: ['acme/web', 'acme/ops'] })).followers).toEqual(['acme/web', 'acme/ops']);
});

test('starting an issue with follower repos brings each up under its holder; a refused follower refuses the start whole', async () => {
	const { system } = team();
	await system.issues.open(USER, 'login', 'Fix login', 'It loops.', 'acme/api');
	await system.messaging.send(USER, 'issue_followers', { issue: 'acme/api#login', repos: ['acme/web', 'acme/ops'] });
	add(system, 'ops', { repo: 'acme/ops', track: 'login', state: 'idle' });
	const body = { type: 'free', track: 'login', task: 'Fix it', repo: 'acme/api', issue: 'acme/api#login' };
	expect((await refusal(() => system.messaging.send(USER, 'start', body))).message).toMatch(/acme\/ops@login already exists/);
	expect(system.bus.issue('acme/api#login')!.holder).toBeNull();
	expect(system.bus.liveAt('acme/api@login')).toBeNull();
	const out = await system.messaging.send(USER, 'start', { ...body, existing: true });
	expect(out.followers).toEqual([
		{ repo: 'acme/web', slot: 'acme/web@login', outcome: 'started' },
		{ repo: 'acme/ops', slot: 'acme/ops@login', outcome: 'led' }
	]);
	expect(system.bus.liveAt('acme/api@login')!.task).toMatch(/follower repos, so acme\/web@login, acme\/ops@login come up as your followers/);
	expect(system.bus.liveAt('acme/web@login')).toMatchObject({ lead: 'acme/api@login' });
	expect(system.bus.liveAt('acme/web@login')!.task).toMatch(/holds the issue acme\/api#login/);
	expect(system.bus.session('ops').lead).toBe('acme/api@login');
});

test("passing an issue with follower repos brings them up on the slot's track", async () => {
	const { system } = team();
	await system.issues.open(USER, 'login', 'Fix login', '', 'acme/api');
	await system.messaging.send(USER, 'issue_followers', { issue: 'acme/api#login', repos: ['acme/web'] });
	const out = await system.messaging.send(USER, 'issue_assign', { issue: 'acme/api#login', to: LEAD });
	expect(out.holder).toBe(LEAD);
	expect(out.followers).toEqual([{ repo: 'acme/web', slot: 'acme/web@t', outcome: 'started' }]);
});

test('a lead whose followers have not landed stays up with its issue held, and finishes once the last one lands', async () => {
	const { system } = team();
	await system.issues.open(USER, 'login', 'Fix login', '', 'acme/api', LEAD);
	await system.messaging.send(USER, 'follower', { lead: LEAD, repo: 'acme/web' });
	await system.messaging.send(USER, 'follower', { lead: LEAD, repo: 'acme/ops' });
	const done = await system.messaging.send(LEAD, 'land', { summary: 'The change.', built: 'What was built.', title: 'Nothing to change in the api', about: 'acme/api#login', end: true, no_code: true });
	expect(done.closed).toBeNull();
	expect(system.bus.session('lead')).toMatchObject({ stage: FOLLOWERS, landed_at: null });
	expect(system.bus.issue('acme/api#login')!.state).toBe('held');
	await system.messaging.send(LEAD, 'status', { stage: 'building', text: 'helping web' });
	expect(system.bus.session('lead').stage).toBe(FOLLOWERS);
	await system.messaging.send('acme/web@t', 'land', { summary: 'The change.', built: 'What was built.', title: 'web done', end: true, no_code: true });
	expect(system.bus.issue('acme/api#login')!.state).toBe('held');
	await system.messaging.send(USER, 'lead', { to: 'acme/ops@t' });
	expect(system.bus.issue('acme/api#login')).toMatchObject({ state: 'closed', landed: true });
	expect(system.bus.session('lead')).toMatchObject({ stage: LANDED, finishing: null });
	expect(system.bus.pending(LEAD).at(-1)?.body.text).toMatch(/Every follower of yours has landed/);
});

test('land no_code is refused for a slot not holding the issue, and finishes plain work at once', async () => {
	const { system } = team();
	await system.issues.open(USER, 'login', 'Fix login', '', 'acme/api');
	expect((await refusal(() => system.messaging.send(LEAD, 'land', { summary: 'The change.', built: 'What was built.', title: 'x', about: 'acme/api#login', end: true, no_code: true }))).message).toMatch(/does not hold/);
	const out = await system.messaging.send(LEAD, 'land', { summary: 'The change.', built: 'What was built.', title: 'Answered the question', end: true, no_code: true });
	expect(out.landed).toBe('Answered the question');
	expect(system.bus.session('lead').stage).toBe(LANDED);
});
