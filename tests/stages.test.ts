import { expect, test } from 'vitest';
import { SEAN } from '../src/lib/server/model';
import { add, apiCommit, makeSystem, refusal } from './helpers';

const SLOT = 'acme/api@a';
const ISSUE = 'acme/api#fix-login';

async function withIssue() {
	const made = makeSystem();
	add(made.system, 'a', { repo: 'acme/api', track: 'a', pane: 'w1:p1', state: 'working' });
	await made.system.messaging.send(SEAN, 'issue_open', { slug: 'fix-login', title: 'Fix login', repo: 'acme/api', holder: SLOT });
	return made;
}

const stage = (system: ReturnType<typeof makeSystem>['system']) => system.bus.session('a').stage;

test('a gated slot goes through every fixed stage as it passes its gates', async () => {
	const { system } = await withIssue();
	const send = (type: string, body: Record<string, unknown>, from = SLOT) => system.messaging.send(from, type, body);
	expect(stage(system)).toBe('planning');
	await send('ask', { kind: 'plan', text: 'Approve?', about: ISSUE });
	expect(stage(system)).toBe('plan_review');
	await send('issue_plan', { issue: ISSUE, link: 'https://claude.ai/artifact/p', approved: true });
	expect(stage(system)).toBe('building');
	await send('ask', { kind: 'question', text: 'Which?' });
	expect(stage(system)).toBe('building');
	await send('ask', { kind: 'done', text: 'Land it?', about: ISSUE });
	expect(stage(system)).toBe('land_review');
	await send('read', {});
	expect(stage(system)).toBe('landing');
	const { short, full } = apiCommit(system);
	await send('landed', { commit: short, about: ISSUE });
	expect(system.bus.session('a')).toMatchObject({ stage: 'landed', status: `Landed: https://github.com/acme/api/commit/${full}` });
});

test('status names a stage with a description, and the slots list shows both', async () => {
	const { system } = await withIssue();
	await system.messaging.send(SLOT, 'status', { stage: 'building', text: 'writing the handler' });
	expect(system.bus.session('a')).toMatchObject({ stage: 'building', status: 'writing the handler' });
	const { slots } = (await system.messaging.send(SEAN, 'slots', {})) as { slots: Record<string, unknown>[] };
	expect(slots[0]).toMatchObject({ stage: 'building', status: 'writing the handler' });
});

test('status refuses gated stages, unregistered ones, and anything after landing until new work arrives', async () => {
	const { system } = await withIssue();
	expect((await refusal(() => system.messaging.send(SLOT, 'status', { stage: 'landed' }))).message).toMatch(/only the bus sets it/);
	expect((await refusal(() => system.messaging.send(SLOT, 'status', { stage: 'rebasing' }))).message).toMatch(/not a registered stage.*stage_add/);
	await system.messaging.send(SLOT, 'landed', { commit: apiCommit(system).short, about: ISSUE });
	expect((await refusal(() => system.messaging.send(SLOT, 'status', { stage: 'building', text: 'pushing' }))).message).toMatch(/your work landed/);
	expect(system.bus.session('a').status).toBe(`Landed: https://github.com/acme/api/commit/${apiCommit(system).full}`);
	await system.messaging.send(SEAN, 'message', { to: SLOT, text: 'one more thing' });
	expect(system.bus.session('a')).toMatchObject({ stage: 'planning', landed_at: null });
	await system.messaging.send(SLOT, 'status', { stage: 'building' });
	expect(system.bus.session('a').status).toBeNull();
});

test('stage_add registers a stage for every agent, in the catalog, and refuses duplicates and bad names', async () => {
	const { system } = await withIssue();
	const out = (await system.messaging.send(SLOT, 'stage_add', { name: 'rebasing', usage: 'Rebasing onto the default branch.' })) as Record<string, any>;
	expect(out.added).toMatchObject({ name: 'rebasing', added_by: SLOT });
	expect(system.bus.pending(SLOT).some((m) => m.type === 'catalog')).toBe(true);
	expect((await system.catalogs.current()).render(false)).toContain('- rebasing: Rebasing onto the default branch.');
	await system.messaging.send(SLOT, 'status', { stage: 'rebasing', text: 'onto main' });
	expect(stage(system)).toBe('rebasing');
	const { stages } = (await system.messaging.send(SLOT, 'stages', {})) as { stages: { name: string }[] };
	expect(stages.map((s) => s.name)).toEqual(['planning', 'plan_review', 'building', 'land_review', 'landing', 'pr_open', 'followers', 'landed', 'rebasing']);
	for (const [name, why] of [
		['rebasing', /already a stage/],
		['building', /already a stage/],
		['idle', /Herdr's state/],
		['Running-Tests', /snake_case/],
		['one_two_three_four', /snake_case/],
		['abcdefghijklmnopqrstuvwxyz', /24/]
	] as const)
		expect((await refusal(() => system.messaging.send(SLOT, 'stage_add', { name, usage: 'x' }))).message).toMatch(why);
});

test.each([
	['landed', 'planning'],
	['building', 'building']
])("a slot brought back up from stage %s is at %s", async (was, now) => {
	const { system } = makeSystem();
	system.launcher.launches = true;
	const s = await system.launcher.start('free', 'web/login', 'fix the login', SEAN, 'acme/api');
	system.bus.updateSession(s.id, { ended: '2026-01-01T00:00:00+00:00', state: 'gone', stage: was });
	await system.slots.bringUp('acme/api@web/login', true);
	expect(system.bus.liveAt('acme/api@web/login')!.stage).toBe(now);
});
