import { expect, test } from 'vitest';
import { working } from '../src/lib/server/launch';
import { isLive, openAsk, SEAN } from '../src/lib/server/model';
import { NUDGE, quiet } from '../src/lib/server/system/waker';
import { add, makeSystem, refusal } from './helpers';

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
	await system.messaging.send(SLOT, 'status', { text: 'building' });
	expect(openAsk(system.bus.messages(), SLOT)).toBeNull();
});

test("a gated agent cannot close its own issue; its landing does, and sean's close always works", async () => {
	const { system } = await withIssue();
	expect((await refusal(() => system.messaging.send(SLOT, 'issue_close', { issue: ISSUE, note: 'done' }))).message).toMatch(/gated leash/);
	const out = await system.messaging.send(SLOT, 'landed', { link: 'https://github.com/acme/api/pull/7', about: ISSUE });
	expect(out.closed).toBe(ISSUE);
	expect(system.bus.issue(ISSUE)).toMatchObject({ state: 'closed', closing_note: 'Landed: https://github.com/acme/api/pull/7' });
	expect(system.bus.pending(SEAN).some((m) => m.type === 'landed')).toBe(true);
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
	await system.messaging.send(SLOT, 'landed', { link: 'abc123', about: ISSUE });
	await system.waker.watch();
	expect(isLive(system.bus.session('a'))).toBe(true);
	system.bus.updateSession('a', { state: 'idle', idle_since: new Date().toISOString() });
	await system.waker.watch();
	expect(isLive(system.bus.session('a'))).toBe(false);

	const kept = await withIssue();
	await kept.system.messaging.send(SEAN, 'leash', { to: SLOT, keep_open: true });
	await kept.system.messaging.send(SLOT, 'read', {});
	await kept.system.messaging.send(SLOT, 'landed', { link: 'abc123', about: ISSUE });
	kept.system.bus.updateSession('a', { state: 'idle', idle_since: new Date().toISOString() });
	await kept.system.waker.watch();
	expect(isLive(kept.system.bus.session('a'))).toBe(true);
});

test('a quiet agent is nudged once, then sean is told; an open ask exempts it', async () => {
	const { system, herdr } = await withIssue();
	await system.messaging.send(SLOT, 'read', {});
	const since = new Date(Date.now() - 11 * 60000).toISOString();
	system.bus.updateSession('a', { state: 'idle', idle_since: since });
	await system.waker.watch();
	await system.waker.watch();
	expect(herdr.woken.filter(([, line]) => line === NUDGE)).toHaveLength(1);
	expect(system.bus.pending(SEAN).some((m) => /at rest/.test(String(m.body.text)))).toBe(false);
	await system.waker.watch(Date.now() + 10 * 60000);
	expect(system.bus.pending(SEAN).filter((m) => /at rest/.test(String(m.body.text)))).toHaveLength(1);
	expect(quiet(system.bus.session('a'), system.bus.messages(), system.config.current(), Date.now() + 10 * 60000)).toBe(true);

	await system.messaging.send(SLOT, 'ask', { kind: 'question', text: 'Which flow?' });
	expect(quiet(system.bus.session('a'), system.bus.messages(), system.config.current(), Date.now() + 10 * 60000)).toBe(false);
});

test('the brief says how to work under each leash', () => {
	expect(working('gated')).toMatch(/Before changing any file, plan the work by the plan skill, record it on your issue with issue_plan/);
	expect(working('gated')).toMatch(/the bus ends your Session/);
	expect(working('free', true)).toMatch(/Your leash is free/);
	expect(working('free', true)).toMatch(/kept open/);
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
	await system.messaging.send(SLOT, 'landed', { link: 'abc123', about: ISSUE });
	await system.messaging.send(SLOT, 'issue_plan', { issue: ISSUE, link: 'https://claude.ai/artifact/p', approved: true });
	expect(system.bus.issue(ISSUE)?.plan).toMatchObject({ link: 'https://claude.ai/artifact/p' });
	add(system, 'b', { repo: 'acme/api', track: 'b' });
	expect((await refusal(() => system.messaging.send('acme/api@b', 'issue_plan', { issue: ISSUE, link: 'x' }))).message).toMatch(/did not close it/);
});
