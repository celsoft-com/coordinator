import { expect, test } from 'vitest';
import { USER } from '../src/lib/server/model';
import { add, makeSystem, refusal } from './helpers';

const SLOT = 'acme/api@fix';

test("a slot's Properties and Badges are set by name, replaced in place, cleared with no value or label, and kept for its next agent", async () => {
	const { system } = makeSystem();
	add(system, 'a1', { track: 'fix', repo: 'acme/api', type: 'free', state: 'idle' });
	const send = (type: string, body: Record<string, unknown>, from = USER) => system.messaging.send(from, type, body);
	await send('slot_property', { slot: SLOT, name: 'Jira ticket', value: 'WEB-142', link: 'https://acme.atlassian.net/browse/WEB-142' });
	await send('slot_property', { slot: SLOT, name: 'QA', value: 'Waiting' }, 'acme/api@other');
	await send('slot_property', { slot: SLOT, name: 'Jira ticket', value: 'WEB-143' });
	expect(system.bus.latestAt(SLOT)!.properties).toMatchObject([{ name: 'Jira ticket', value: 'WEB-143', link: null, by: USER }, { name: 'QA', value: 'Waiting', by: 'acme/api@other' }]);
	await send('slot_property', { slot: SLOT, name: 'QA' });
	expect(system.bus.latestAt(SLOT)!.properties.map((p) => p.name)).toEqual(['Jira ticket']);

	await send('slot_badge', { slot: SLOT, name: 'ticket', label: 'Ticket in review', tone: 'warning' });
	await send('slot_badge', { slot: SLOT, name: 'reviews', label: 'Reviews 2/2', tone: 'success' });
	await send('slot_badge', { slot: SLOT, name: 'ticket', label: 'Ticket approved', tone: 'success' });
	expect(system.bus.latestAt(SLOT)!.badges).toMatchObject([{ name: 'ticket', label: 'Ticket approved', tone: 'success' }, { name: 'reviews', label: 'Reviews 2/2' }]);
	await send('slot_badge', { slot: SLOT, name: 'reviews' });
	expect(system.bus.latestAt(SLOT)!.badges.map((b) => b.name)).toEqual(['ticket']);

	expect(await send('slot', { slot: SLOT })).toMatchObject({
		slot: SLOT, stage: 'planning', landing: null, issues: [],
		properties: [{ name: 'Jira ticket', value: 'WEB-143', link: null }], badges: [{ name: 'ticket', label: 'Ticket approved', tone: 'success' }]
	});
	expect((await refusal(() => send('slot_badge', { slot: 'acme/api@none', name: 'x', label: 'y' }))).message).toMatch(/knows no slot acme\/api@none/);
	expect((await refusal(() => send('slot_badge', { slot: SLOT, name: 'x', label: 'y', tone: 'pink' }))).message).toMatch(/tone/);

	system.bus.updateSession('a1', { state: 'done', ended: new Date().toISOString() });
	const next = await system.launcher.start('free', 'fix', 'Carry on', USER, 'acme/api');
	expect(system.bus.session(next.id)).toMatchObject({ properties: [{ name: 'Jira ticket' }], badges: [{ name: 'ticket' }] });
});
