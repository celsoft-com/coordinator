import { expect, test } from 'vitest';
import { working } from '../src/lib/server/brief';
import { IssueSchema, isLive, openAsk, USER } from '../src/lib/server/model';
import { quiet } from '../src/lib/server/system/waker';
import { add, apiCommit, makeSystem, refusal } from './helpers';

const SLOT = 'acme/api@a';
const ISSUE = 'acme/api#fix-login';

async function withIssue() {
	const made = makeSystem();
	add(made.system, 'a', { repo: 'acme/api', track: 'a', pane: 'w1:p1', state: 'working' });
	await made.system.messaging.send(USER, 'issue_open', { slug: 'fix-login', title: 'Fix login', repo: 'acme/api', holder: SLOT });
	return made;
}

test('an ask reaches user and stays open until the agent sends anything else', async () => {
	const { system } = await withIssue();
	await system.messaging.send(SLOT, 'ask', { kind: 'plan', text: 'Approve the login fix?', about: ISSUE });
	const asked = system.bus.pending(USER).find((m) => m.type === 'ask');
	expect(asked?.body).toMatchObject({ kind: 'plan', text: 'Approve the login fix?' });
	expect(openAsk(system.bus.messages(), SLOT)?.id).toBe(asked!.id);
	await system.messaging.send(SLOT, 'status', { stage: 'building', text: 'building' });
	expect(openAsk(system.bus.messages(), SLOT)).toBeNull();
});

test("a gated agent cannot close its own issue; its landing does, and the user's close always works", async () => {
	const { system } = await withIssue();
	expect((await refusal(() => system.messaging.send(SLOT, 'issue_close', { issue: ISSUE, note: 'done' }))).message).toMatch(/gated leash/);
	const { short, full } = apiCommit(system);
	const link = `https://github.com/acme/api/commit/${full}`;
	const out = await system.messaging.send(SLOT, 'landed', { commit: short, about: ISSUE });
	expect(out).toMatchObject({ closed: ISSUE, landed: link, commit: full });
	expect(system.bus.issue(ISSUE)).toMatchObject({ state: 'closed', closing_note: `Landed: ${link}` });
	expect(system.bus.pending(USER).find((m) => m.type === 'landed')?.body).toMatchObject({ commit: full, link });
});

test('a free agent may close its own issue', async () => {
	const { system } = await withIssue();
	await system.messaging.send(USER, 'leash', { to: SLOT, leash: 'free' });
	await system.messaging.send(SLOT, 'issue_close', { issue: ISSUE, note: 'done' });
	expect(system.bus.issue(ISSUE)?.state).toBe('closed');
});

test('only user sets the leash, it lives on the slot, and the slot is told', async () => {
	const { system } = await withIssue();
	expect((await refusal(() => system.messaging.send(SLOT, 'leash', { to: SLOT, leash: 'free' }))).message).toMatch(/only user/);
	await system.messaging.send(USER, 'leash', { to: SLOT, leash: 'free', keep_open: true });
	expect(system.bus.session('a')).toMatchObject({ leash: 'free', keep_open: true });
	expect(system.bus.pending(SLOT).at(-1)?.body.text).toMatch(/Your leash is now free/);
});

test('a landed agent is ended once at rest, unless kept open', async () => {
	const { system } = await withIssue();
	await system.messaging.send(SLOT, 'landed', { commit: apiCommit(system).short, about: ISSUE });
	await system.waker.watch();
	expect(isLive(system.bus.session('a'))).toBe(true);
	system.bus.updateSession('a', { state: 'idle', idle_since: new Date().toISOString() });
	await system.waker.watch();
	expect(isLive(system.bus.session('a'))).toBe(false);

	const kept = await withIssue();
	await kept.system.messaging.send(USER, 'leash', { to: SLOT, keep_open: true });
	await kept.system.messaging.send(SLOT, 'read', {});
	await kept.system.messaging.send(SLOT, 'landed', { commit: apiCommit(kept.system).short, about: ISSUE });
	kept.system.bus.updateSession('a', { state: 'idle', idle_since: new Date().toISOString() });
	await kept.system.waker.watch();
	expect(isLive(kept.system.bus.session('a'))).toBe(true);
});

test('an agent whose PR waits on its merge is ended at rest only when its land had end', async () => {
	for (const end of [false, true]) {
		const { system } = await withIssue();
		await system.messaging.send(SLOT, 'read', {});
		system.bus.putLanding({ slot: SLOT, repo: 'acme/api', branch: 'a', method: 'pr', title: 'x', about: ISSUE, end, state: 'pr_open' });
		system.bus.updateSession('a', { stage: 'pr_open', state: 'idle', idle_since: new Date().toISOString() });
		await system.waker.watch();
		expect(isLive(system.bus.session('a'))).toBe(!end);
	}
});

test('an idle agent is never typed into or reported, only flagged gone quiet past the Idle warning; an open ask exempts it', async () => {
	const { system, herdr } = await withIssue();
	await system.messaging.send(SLOT, 'read', {});
	const before = herdr.woken.length;
	system.bus.updateSession('a', { state: 'idle', idle_since: new Date(Date.now() - 9 * 60000).toISOString() });
	await system.waker.watch();
	await system.waker.step();
	const flagged = () => quiet(system.bus.session('a'), system.bus.messages(), system.config.current());
	expect(flagged()).toBe(false);
	system.bus.updateSession('a', { idle_since: new Date(Date.now() - 11 * 60000).toISOString() });
	await system.waker.watch();
	await system.waker.step();
	expect(flagged()).toBe(true);
	expect(herdr.woken.length).toBe(before);
	expect(system.bus.pending(USER).some((m) => /at rest/.test(String(m.body.text)))).toBe(false);

	await system.messaging.send(SLOT, 'ask', { kind: 'question', text: 'Which flow?' });
	expect(flagged()).toBe(false);
});

test('the brief says how to work under each leash', () => {
	expect(working('gated')).toMatch(/Before changing any file, plan the work by the plan skill, record it on your issue with issue_plan/);
	expect(working('gated')).toMatch(/as soon as you publish it[\s\S]*as many plans as you make[\s\S]*The bus is the record of approval[\s\S]*check the bus \(issues\)/);
	expect(working('gated')).toMatch(/the bus ends your Session/);
	expect(working('free', true)).toMatch(/Your leash is free/);
	expect(working('free', true)).toMatch(/kept open/);
});

test('the brief tells every agent what a Work PR is, and a gated agent to ask kind pr before sending one', () => {
	for (const leash of ['gated', 'free'] as const) expect(working(leash)).toMatch(/send pr \(repo, head, base, title, body, about\)[\s\S]*never a landing[\s\S]*pr_close/);
	expect(working('gated')).toMatch(/Before you send pr, ask the user to approve it \(kind pr\)/);
	expect(working('free')).not.toMatch(/kind pr/);
});

test('a start carries its leash and keep open onto the slot', async () => {
	const { system } = makeSystem();
	const s = await system.launcher.start('free', 'loose', 'x', USER, 'acme/api', 'free', true);
	expect(system.bus.session(s.id)).toMatchObject({ leash: 'free', keep_open: true });
});

test("an issue keeps every plan its holder records, each named and approved on its own; others may not record one", async () => {
	const { system } = await withIssue();
	const one = 'https://claude.ai/artifact/plan1';
	const two = 'https://claude.ai/artifact/plan2';
	await system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link: one });
	expect(system.bus.issue(ISSUE)?.plans).toMatchObject([{ name: 'Plan', link: one, by: SLOT, approved_at: null }]);
	await system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link: one, name: 'Phase 1: the redirect', approved: true });
	const approved = system.bus.issue(ISSUE)!.plans[0];
	expect(approved).toMatchObject({ name: 'Phase 1: the redirect' });
	expect(approved.approved_at).not.toBeNull();
	await system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link: one });
	expect(system.bus.issue(ISSUE)!.plans[0]).toEqual(approved);
	await system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link: two, name: 'Phase 2: the tests' });
	expect(system.bus.issue(ISSUE)?.plans).toMatchObject([
		{ link: one, approved_at: approved.approved_at },
		{ name: 'Phase 2: the tests', link: two, approved_at: null }
	]);
	add(system, 'b', { repo: 'acme/api', track: 'b' });
	expect((await refusal(() => system.messaging.send('acme/api@b', 'issue_plan', { issue: ISSUE, link: one }))).message).toMatch(/does not hold/);
	expect((await refusal(() => system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link: two, name: 'two\nlines' }))).message).toMatch(/one line/);
});

test("The user's approval on their page is recorded and tells the holder to check it and carry on", async () => {
	const { system } = await withIssue();
	const link = 'https://claude.ai/artifact/plan2';
	await system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link, name: 'Phase 2' });
	await system.messaging.send(USER, 'issue_plan', { issue: ISSUE, link, approved: true });
	expect(system.bus.issue(ISSUE)!.plans[0].approved_at).not.toBeNull();
	expect(system.bus.liveAt(SLOT)?.stage).toBe('building');
	const told = system.bus.pending(SLOT).at(-1)?.body;
	expect(told).toMatchObject({ event: 'plan approved' });
	expect(String(told?.text)).toMatch(new RegExp(`^Phase 2: ${link}\\. The user approved it on their page; check it with issues`));
});

test("an issue's one plan from before carries over as its first plan", () => {
	const loaded = IssueSchema.parse({ repo: 'acme/api', slug: 'old', title: 'Old', opened_by: USER, plan: { link: 'https://claude.ai/artifact/p', by: SLOT, approved_at: '2026-01-01T00:00:00+00:00' } });
	expect(loaded.plans).toMatchObject([{ name: 'Plan', link: 'https://claude.ai/artifact/p', approved_at: '2026-01-01T00:00:00+00:00' }]);
	expect('plan' in loaded).toBe(false);
});

test('a closed issue keeps taking plans from the slot that closed it, and from user', async () => {
	const { system } = await withIssue();
	await system.messaging.send(SLOT, 'landed', { commit: apiCommit(system).short, about: ISSUE });
	await system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link: 'https://claude.ai/artifact/p', approved: true });
	expect(system.bus.issue(ISSUE)?.plans).toMatchObject([{ link: 'https://claude.ai/artifact/p' }]);
	add(system, 'b', { repo: 'acme/api', track: 'b' });
	expect((await refusal(() => system.messaging.send('acme/api@b', 'issue_plan', { issue: ISSUE, link: 'https://claude.ai/artifact/x' }))).message).toMatch(/did not close it/);
});

test('a landing names a commit that is in its repo', async () => {
	const { system } = await withIssue();
	expect((await refusal(() => system.messaging.send(SLOT, 'landed', { commit: 'deadbeef', about: ISSUE }))).message).toMatch(
		/no commit deadbeef in acme\/api/
	);
	expect(system.bus.issue(ISSUE)?.state).toBe('held');
});

test('the brief tells every agent to publish the pages it shows the user as documents', () => {
	for (const leash of ['gated', 'free'] as const) expect(working(leash)).toMatch(/publish it as one of your issue's documents with doc_publish[\s\S]*better home than a Claude artifact/);
});
