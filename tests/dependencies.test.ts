/** Issue dependencies: an issue waits on the issues it is blocked by, in any repo, until each lands; it is never handed out while
 * blocked, the graph never holds a cycle, and the bus says when an issue is ready or a blocker closed without landing. */

import { join } from 'node:path';
import { expect, test } from 'vitest';
import { issue, Refused, SEAN } from '../src/lib/server/model';
import type { System } from '../src/lib/server/system';
import { add, clone, makeSystem, refusal } from './helpers';

const [A, B, WEB] = ['acme/api@a', 'acme/api@b', 'acme/web@c'];
const [BASE, NEXT, LATER, BANNER] = ['acme/api#base', 'acme/api#next', 'acme/api#later', 'acme/web#banner'];

type Answer = Record<string, any>;

async function system(): Promise<System> {
	const { system, tmp } = makeSystem();
	clone(join(tmp, 'Development', 'repos', 'acme', 'web'));
	add(system, 'sa', { repo: 'acme/api', track: 'a' });
	add(system, 'sb', { repo: 'acme/api', track: 'b' });
	add(system, 'sc', { repo: 'acme/web', track: 'c' });
	await send(system, SEAN, 'issue_open', { slug: 'base', title: 'Base', repo: 'acme/api' });
	await send(system, SEAN, 'issue_open', { slug: 'next', title: 'Next', repo: 'acme/api', blocked_by: [BASE] });
	return system;
}

function send(s: System, sender: string, type: string, body: Record<string, unknown> = {}): Promise<Answer> {
	return s.messaging.send(sender, type, body) as Promise<Answer>;
}

async function refused(act: () => unknown, why: string): Promise<void> {
	const e = await refusal(act);
	expect(e).toBeInstanceOf(Refused);
	expect(e.message).toContain(why);
}

/** The issue events told to a slot or sean, as event: text. */
const told = (s: System, to: string, issue: string) =>
	s.bus.messages().filter((m) => m.to === to && m.type === 'issue' && m.body.issue === issue).map((m) => `${m.body.event}: ${m.body.text}`);

/** Land an issue as its holder does: held, then closed through its landing. */
function land(s: System, slot: string, address: string): void {
	s.issues.assign(slot, address, slot);
	s.issues.close(slot, address, 'Landed: abc', true);
}

test('an issue opened with blocked_by is blocked, and issues carries blocked_by, blocked, and landed', async () => {
	const s = await system();
	const listed = (await send(s, A, 'issues', { repo: 'acme/api' })).issues as Answer[];
	expect(listed.find((i) => i.issue === NEXT)).toMatchObject({ blocked_by: [BASE], blocked: true, landed: false });
	expect(listed.find((i) => i.issue === BASE)).toMatchObject({ blocked_by: [], blocked: false });
});

test('a dependency on itself, an unknown issue, or one closed without landing is refused', async () => {
	const s = await system();
	await refused(() => send(s, A, 'issue_block', { issue: BASE, on: BASE }), 'cannot wait on itself');
	await refused(() => send(s, A, 'issue_block', { issue: BASE, on: 'acme/api#nope' }), 'no issue acme/api#nope');
	await refused(() => send(s, SEAN, 'issue_open', { slug: 'x', title: 'X', repo: 'acme/api', blocked_by: ['acme/api#nope'] }), 'no issue');
	expect(s.bus.issue('acme/api#x')).toBeNull();
	await send(s, SEAN, 'issue_open', { slug: 'dropped', title: 'Dropped', repo: 'acme/api' });
	await send(s, SEAN, 'issue_close', { issue: 'acme/api#dropped', note: 'not needed' });
	await refused(() => send(s, A, 'issue_block', { issue: BASE, on: 'acme/api#dropped' }), 'closed without landing');
	land(s, A, BASE);
	await send(s, SEAN, 'issue_open', { slug: 'later', title: 'Later', repo: 'acme/api', blocked_by: [BASE] });
	expect((await send(s, A, 'issues', { repo: 'acme/api', state: 'open' })).issues.find((i: Answer) => i.issue === LATER).blocked).toBe(false);
});

test('a cycle is refused at any depth, across repos, naming the chain', async () => {
	const s = await system();
	await send(s, WEB, 'issue_open', { slug: 'banner', title: 'Banner', blocked_by: [NEXT] });
	await refused(() => send(s, A, 'issue_block', { issue: BASE, on: NEXT }), `${NEXT} waits on ${BASE}, so ${BASE} cannot wait on ${NEXT}`);
	await refused(() => send(s, A, 'issue_block', { issue: BASE, on: BANNER }), `${BANNER} waits on ${NEXT} waits on ${BASE}`);
	await refused(() => send(s, A, 'issue_block', { issue: NEXT, on: BASE }), `${NEXT} already waits on ${BASE}`);
	expect(s.bus.issue(BASE)!.blocked_by).toEqual([]);
});

test('issue_take with none named skips a blocked issue; naming one in take, assign, or start is refused with what it waits on', async () => {
	const s = await system();
	s.issues.move(SEAN, NEXT, 'top');
	expect((await send(s, A, 'issue_take')).issue).toBe(BASE);
	await refused(() => send(s, B, 'issue_take'), 'no open issue in acme/api is free');
	await refused(() => send(s, B, 'issue_take', { issue: NEXT }), `${NEXT} is blocked: it waits on ${BASE} to land`);
	await refused(() => send(s, SEAN, 'issue_assign', { issue: NEXT, to: B }), 'waits on acme/api#base');
	await refused(() => send(s, SEAN, 'start', { type: 'free', track: 'next', repo: 'acme/api', task: 'go', issue: NEXT }), 'is blocked');
	expect(s.bus.issue(NEXT)!.holder).toBeNull();
});

test('closing a blocker through its landing frees its dependents, and their holder and sean are told it is ready', async () => {
	const s = await system();
	await send(s, SEAN, 'issue_open', { slug: 'other', title: 'Other', repo: 'acme/api' });
	await send(s, SEAN, 'issue_block', { issue: NEXT, on: 'acme/api#other' });
	land(s, A, BASE);
	expect(told(s, SEAN, NEXT)).toEqual([]);
	land(s, A, 'acme/api#other');
	expect(s.bus.issue('acme/api#other')!.landed).toBe(true);
	expect(told(s, SEAN, NEXT)).toEqual(['ready: acme/api#other landed; it waits on nothing now']);
	expect((await send(s, B, 'issue_take', { issue: NEXT })).holder).toBe(B);
});

test('a held issue stays held when blocked, its holder is told, and hears when it is ready again', async () => {
	const s = await system();
	await send(s, SEAN, 'issue_open', { slug: 'held', title: 'Held', repo: 'acme/api', holder: B });
	await send(s, SEAN, 'issue_block', { issue: 'acme/api#held', on: BASE });
	expect(s.bus.issue('acme/api#held')!.holder).toBe(B);
	expect(told(s, B, 'acme/api#held')).toEqual([`now waits on: ${BASE}`]);
	land(s, A, BASE);
	expect(told(s, B, 'acme/api#held').at(-1)).toBe(`ready: ${BASE} landed; it waits on nothing now`);
});

test('a blocker closed without landing leaves its dependents blocked, sean is told which, and issue_unblock frees them', async () => {
	const s = await system();
	await send(s, SEAN, 'issue_close', { issue: BASE, note: 'won’t do' });
	expect(s.bus.issue(BASE)!.landed).toBe(false);
	expect(told(s, SEAN, BASE)).toEqual([`closed without landing: it still blocks ${NEXT}; drop the dependency with issue_unblock to free them`]);
	expect((await send(s, A, 'issues', { state: 'open' })).issues[0]).toMatchObject({ issue: NEXT, blocked: true });
	await refused(() => send(s, A, 'issue_unblock', { issue: NEXT, on: 'acme/api#nope' }), 'does not wait on');
	const freed = await send(s, A, 'issue_unblock', { issue: NEXT, on: BASE });
	expect(freed).toMatchObject({ blocked_by: [], blocked: false });
	expect(told(s, SEAN, NEXT)).toEqual([`ready: it no longer waits on ${BASE}; it waits on nothing now`]);
});

test('an issue closed before dependencies existed loads as not landed', () => {
	const old = issue({ repo: 'acme/api', slug: 'old', title: 'Old', opened_by: SEAN, state: 'closed' });
	expect(old).toMatchObject({ landed: false, blocked_by: [] });
	expect(issue({ repo: 'acme/api', slug: 'o', title: 'O', opened_by: SEAN, landed: true }).landed).toBe(false);
});
