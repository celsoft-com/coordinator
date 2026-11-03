import { expect, test } from 'vitest';
import { working } from '../src/lib/server/launch';
import { isLive, openAsk, SEAN } from '../src/lib/server/model';
import { quiet } from '../src/lib/server/system/waker';
import { add, apiCommit, makeSystem, refusal } from './helpers';

const SLOT = 'acme/api@a';
const ISSUE = 'acme/api#fix-login';

async function withIssue() {
	const made = makeSystem();
	add(made.system, 'a', { repo: 'acme/api', track: 'a', pane: 'w1:p1', state: 'working' });
	await made.system.messaging.send(SEAN, 'issue_open', { slug: 'fix-login', title: 'Fix login', repo: 'acme/api', holder: SLOT });
	return made;
}

test('an ask reaches sean and stays open until the agent sends anything else', async () => {
	const { system } = await withIssue();
	await system.messaging.send(SLOT, 'ask', { kind: 'plan', text: 'Approve the login fix?', about: ISSUE });
	const asked = system.bus.pending(SEAN).find((m) => m.type === 'ask');
	expect(asked?.body).toMatchObject({ kind: 'plan', text: 'Approve the login fix?' });
	expect(openAsk(system.bus.messages(), SLOT)?.id).toBe(asked!.id);
	await system.messaging.send(SLOT, 'status', { stage: 'building', text: 'building' });
	expect(openAsk(system.bus.messages(), SLOT)).toBeNull();
});

test("a gated agent cannot close its own issue; its landing does, and sean's close always works", async () => {
	const { system } = await withIssue();
	expect((await refusal(() => system.messaging.send(SLOT, 'issue_close', { issue: ISSUE, note: 'done' }))).message).toMatch(/gated leash/);
	const { short, full } = apiCommit(system);
	const link = `https://github.com/acme/api/commit/${full}`;
	const out = await system.messaging.send(SLOT, 'landed', { commit: short, about: ISSUE });
	expect(out).toMatchObject({ closed: ISSUE, landed: link, commit: full });
	expect(system.bus.issue(ISSUE)).toMatchObject({ state: 'closed', closing_note: `Landed: ${link}` });
	expect(system.bus.pending(SEAN).find((m) => m.type === 'landed')?.body).toMatchObject({ commit: full, link });
});

test('a free agent may close its own issue', async () => {
	const { system } = await withIssue();
	await system.messaging.send(SEAN, 'leash', { to: SLOT, leash: 'free' });
	await system.messaging.send(SLOT, 'issue_close', { issue: ISSUE, note: 'done' });
	expect(system.bus.issue(ISSUE)?.state).toBe('closed');
});

test('only sean sets the leash, it lives on the slot, and the slot is told', async () => {
	const { system } = await withIssue();
	expect((await refusal(() => system.messaging.send(SLOT, 'leash', { to: SLOT, leash: 'free' }))).message).toMatch(/only sean/);
	await system.messaging.send(SEAN, 'leash', { to: SLOT, leash: 'free', keep_open: true });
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
	await kept.system.messaging.send(SEAN, 'leash', { to: SLOT, keep_open: true });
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
	expect(system.bus.pending(SEAN).some((m) => /at rest/.test(String(m.body.text)))).toBe(false);

	await system.messaging.send(SLOT, 'ask', { kind: 'question', text: 'Which flow?' });
	expect(flagged()).toBe(false);
});

test('the brief says how to work under each leash', () => {
	expect(working('gated')).toMatch(/Before changing any file, plan the work by the plan skill, record it on your issue with issue_plan/);
	expect(working('gated')).toMatch(/the bus ends your Session/);
	expect(working('free', true)).toMatch(/Your leash is free/);
	expect(working('free', true)).toMatch(/kept open/);
});

test('the brief tells every agent what a Work PR is, and a gated agent to ask kind pr before sending one', () => {
	for (const leash of ['gated', 'free'] as const) expect(working(leash)).toMatch(/send pr \(repo, head, base, title, body, about\)[\s\S]*never a landing[\s\S]*pr_close/);
	expect(working('gated')).toMatch(/Before you send pr, ask Sean to approve it \(kind pr\)/);
	expect(working('free')).not.toMatch(/kind pr/);
});

test('a start carries its leash and keep open onto the slot', async () => {
	const { system } = makeSystem();
	const s = await system.launcher.start('free', 'loose', 'x', SEAN, 'acme/api', 'free', true);
	expect(system.bus.session(s.id)).toMatchObject({ leash: 'free', keep_open: true });
});

test("an issue's holder records its plan, then its approval; a new link starts over, and others may not", async () => {
	const { system } = await withIssue();
	const link = 'https://claude.ai/artifact/plan1';
	await system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link });
	expect(system.bus.issue(ISSUE)?.plan).toMatchObject({ link, by: SLOT, approved_at: null });
	await system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link, approved: true });
	const approved = system.bus.issue(ISSUE)!.plan!;
	expect(approved.approved_at).not.toBeNull();
	await system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link, approved: true });
	expect(system.bus.issue(ISSUE)!.plan!.approved_at).toBe(approved.approved_at);
	await system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link: 'https://claude.ai/artifact/plan2' });
	expect(system.bus.issue(ISSUE)?.plan).toMatchObject({ link: 'https://claude.ai/artifact/plan2', approved_at: null });
	add(system, 'b', { repo: 'acme/api', track: 'b' });
	expect((await refusal(() => system.messaging.send('acme/api@b', 'issue_plan', { issue: ISSUE, link }))).message).toMatch(/does not hold/);
	await system.messaging.send(SEAN, 'issue_plan', { issue: ISSUE, link, approved: true });
	expect(system.bus.pending(SLOT).at(-1)?.body).toMatchObject({ event: 'plan approved', text: link });
});

test('a closed issue keeps taking its plan from the slot that closed it, and from sean', async () => {
	const { system } = await withIssue();
	await system.messaging.send(SLOT, 'landed', { commit: apiCommit(system).short, about: ISSUE });
	await system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link: 'https://claude.ai/artifact/p', approved: true });
	expect(system.bus.issue(ISSUE)?.plan).toMatchObject({ link: 'https://claude.ai/artifact/p' });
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
