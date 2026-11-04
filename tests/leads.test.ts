import { expect, test } from 'vitest';
import { identity, working } from '../src/lib/server/launch';
import { briefing, handover, released, unled } from '../src/lib/server/leads';
import { USER } from '../src/lib/server/model';
import { quiet } from '../src/lib/server/system/waker';
import { add, apiCommit, makeSystem, refusal } from './helpers';

const LEAD = 'acme/web@t';
const FOLLOWER = 'acme/api@t';

function pair() {
	const made = makeSystem();
	add(made.system, 'lead', { repo: 'acme/web', track: 't', pane: 'w1:p1', state: 'idle' });
	add(made.system, 'follower', { repo: 'acme/api', track: 't', pane: 'w2:p1', state: 'idle' });
	return made;
}

test('only user gives a slot its lead, and never one that closes a loop', async () => {
	const { system } = pair();
	expect((await refusal(() => system.messaging.send(LEAD, 'lead', { to: FOLLOWER, lead: LEAD }))).message).toMatch(/only user/);
	expect((await refusal(() => system.messaging.send(USER, 'lead', { to: FOLLOWER, lead: FOLLOWER }))).message).toMatch(/itself/);
	await system.messaging.send(USER, 'lead', { to: FOLLOWER, lead: LEAD });
	expect(system.bus.session('follower').lead).toBe(LEAD);
	expect((await refusal(() => system.messaging.send(USER, 'lead', { to: LEAD, lead: FOLLOWER }))).message).toMatch(/already leads/);
});

test('a grant queues the handover for the follower and the briefing for its lead, typed as the user one at a time at rest', async () => {
	const { system, herdr } = pair();
	await system.messaging.send(USER, 'lead', { to: FOLLOWER, lead: LEAD });
	expect(system.bus.session('follower').prompts).toEqual([handover(LEAD)]);
	expect(system.bus.session('lead').prompts).toEqual([briefing(FOLLOWER)]);
	await system.messaging.send(LEAD, 'message', { to: FOLLOWER, text: 'add a file' });
	await system.waker.step();
	expect(herdr.woken).toContainEqual(['w2:p1', handover(LEAD)]);
	expect(herdr.woken).toContainEqual(['w1:p1', briefing(FOLLOWER)]);
	expect(herdr.woken.some(([, line]) => line.startsWith('BUS:'))).toBe(false);
	expect(system.bus.session('follower').prompts).toEqual([]);
	await system.waker.step();
	expect(herdr.woken.some(([pane, line]) => pane === 'w2:p1' && line.startsWith('BUS: 1 new from acme/web@t'))).toBe(true);
});

test('clearing a lead tells both, and a new lead takes over from the old', async () => {
	const { system } = pair();
	add(system, 'other', { repo: 'acme/ops', track: 't', pane: 'w3:p1', state: 'idle' });
	await system.messaging.send(USER, 'lead', { to: FOLLOWER, lead: LEAD });
	await system.messaging.send(USER, 'lead', { to: FOLLOWER, lead: 'acme/ops@t' });
	expect(system.bus.session('follower').prompts.slice(1)).toEqual([released(LEAD), handover('acme/ops@t')]);
	expect(system.bus.session('lead').prompts.at(-1)).toBe(unled(FOLLOWER));
	await system.messaging.send(USER, 'lead', { to: FOLLOWER });
	expect(system.bus.session('follower').lead).toBeNull();
	expect(system.bus.session('other').prompts.at(-1)).toBe(unled(FOLLOWER));
});

test("a follower's landing and its block on a prompt reach its lead; it is never nudged as quiet", async () => {
	const { system } = pair();
	await system.messaging.send(USER, 'lead', { to: FOLLOWER, lead: LEAD });
	system.bus.updateSession('follower', { prompts: [] });
	await system.messaging.send(FOLLOWER, 'landed', { commit: apiCommit(system).short });
	expect(system.bus.pending(LEAD).at(-1)?.body.text).toMatch(/acme\/api@t, which you lead, landed its work: Landed: https:\/\/github.com\/acme\/api\/commit\/[0-9a-f]{40}/);
	system.bus.updateSession('follower', { landed_at: null, state: 'blocked' });
	await system.waker.watch();
	await system.waker.watch();
	expect(system.bus.pending(LEAD).filter((m) => /is blocked/.test(String(m.body.text)))).toHaveLength(1);
	system.bus.updateSession('follower', { state: 'idle', idle_since: new Date(Date.now() - 60 * 60000).toISOString() });
	await system.messaging.send(FOLLOWER, 'read', {});
	await system.waker.watch();
	expect(quiet(system.bus.session('follower'), system.bus.messages(), system.config.current())).toBe(false);
});

test("the briefs name a follower's lead and a lead's followers, and a follower asks its lead, never the user", async () => {
	const { system } = pair();
	await system.messaging.send(USER, 'lead', { to: FOLLOWER, lead: LEAD });
	const kind = system.launcher.types.free;
	const req = { id: 'x', track: 't', token: '', busUrl: '', state: '', task: null, parent: USER, catalog: '', repo: 'acme/api', worktree: '/w' };
	expect(identity(kind, { ...req, lead: LEAD })).toMatch(/Your lead is acme\/web@t/);
	expect(identity(kind, { ...req, followers: [FOLLOWER] })).toMatch(/You lead acme\/api@t/);
	const following = working('gated', false, LEAD);
	expect(following).toMatch(/ask your lead, by bus message, to approve it/);
	expect(following).not.toMatch(/AskUserQuestion tool/);
	expect(working('gated')).toMatch(/ask the user to approve it \(kind plan\)/);
	expect((await system.messaging.send(USER, 'slots', {})).slots).toContainEqual(expect.objectContaining({ slot: FOLLOWER, lead: LEAD }));
});
