/** The issue tracker's rules: unique slugs per repo, held by one slot of its own repo, handed over only by agreement or once
 * its holder has no live agent, and ended only by an explicit close. */

import { join } from 'node:path';
import { expect, test } from 'vitest';
import { issue, issueOrder, Refused, USER } from '../src/lib/server/model';
import type { System } from '../src/lib/server/system';
import { add, clone, makeSystem, refusal } from './helpers';

const [A, B, OTHER] = ['acme/api@a', 'acme/api@b', 'acme/web@c'];
const ISSUE = 'acme/api#fix-login';

type Answer = Record<string, any>;

/** A system with two slots of acme/api and one of acme/web. */
function slots(): System {
	const { system, tmp } = makeSystem();
	clone(join(tmp, 'Development', 'repos', 'acme', 'web'));
	add(system, 'sa', { repo: 'acme/api', track: 'a' });
	add(system, 'sb', { repo: 'acme/api', track: 'b' });
	add(system, 'sc', { repo: 'acme/web', track: 'c' });
	return system;
}

function send(system: System, sender: string, typeName: string, body: Record<string, unknown> = {}): Promise<Answer> {
	return system.messaging.send(sender, typeName, body) as Promise<Answer>;
}

async function read(system: System, slot: string): Promise<Answer[]> {
	return (await send(system, slot, 'read')).messages;
}

async function refused(act: () => unknown, why: string): Promise<void> {
	const e = await refusal(act);
	expect(e).toBeInstanceOf(Refused);
	expect(e.message).toContain(why);
}

test('anyone opens an issue in any repo with a slug unique in that repo', async () => {
	const s = slots();
	expect((await send(s, A, 'issue_open', { slug: 'fix-login', title: 'Fix login' })).issue).toBe(ISSUE);
	expect((await send(s, OTHER, 'issue_open', { slug: 'from-web', title: 'From web', repo: 'acme/api', description: 'd' })).issue).toBe(
		'acme/api#from-web'
	);
	expect((await send(s, OTHER, 'issue_open', { slug: 'fix-login', title: 'Its own' })).issue).toBe('acme/web#fix-login');
	await refused(() => send(s, B, 'issue_open', { slug: 'fix-login', title: 'again' }), 'acme/api#fix-login already exists');
	await refused(() => send(s, USER, 'issue_open', { slug: 'x', title: 't' }), 'name the repo');
	expect((await send(s, USER, 'issue_open', { slug: 'x', title: 't', repo: 'acme/api' })).opened_by).toBe(USER);
});

test('an issue has a type, a task unless it says otherwise', async () => {
	const s = slots();
	expect((await send(s, A, 'issue_open', { slug: 'loops', title: 'Login loops', type: 'bug' })).type).toBe('bug');
	expect((await send(s, A, 'issue_open', { slug: 'tidy', title: 'Tidy up' })).type).toBe('task');
	expect(s.bus.issue('acme/api#loops')!.type).toBe('bug');
});

test('the bus itself keeps a slug unique within its repo, whoever opens it', async () => {
	const s = slots();
	expect(s.bus.addIssue(issue({ repo: 'acme/api', slug: 'dup', title: 'One', opened_by: USER }))).toBe(true);
	expect(s.bus.addIssue(issue({ repo: 'acme/api', slug: 'dup', title: 'Two', opened_by: A }))).toBe(false);
	expect(s.bus.addIssue(issue({ repo: 'acme/web', slug: 'dup', title: 'Elsewhere', opened_by: USER }))).toBe(true);
	expect(s.bus.issue('acme/api#dup')!.title).toBe('One');
});

test("only a slot of the issue's own repo may take it", async () => {
	const s = slots();
	await send(s, A, 'issue_open', { slug: 'fix-login', title: 't' });
	for (const [who, why] of [
		[OTHER, 'works in another repo'],
		[USER, 'user is not one']
	])
		await refused(() => send(s, who, 'issue_take', { issue: ISSUE }), why);
	expect((await send(s, B, 'issue_take', { issue: ISSUE })).holder).toBe(B);
});

test('a held issue is taken only once its holder has no live agent', async () => {
	const s = slots();
	await send(s, A, 'issue_open', { slug: 'fix-login', title: 't' });
	await send(s, A, 'issue_take', { issue: ISSUE });
	await refused(() => send(s, B, 'issue_take', { issue: ISSUE }), 'held by acme/api@a, which has an agent running; ask');
	s.bus.updateSession('sa', { ended: '2026-01-01T00:00:00+00:00' });
	expect((await send(s, B, 'issue_take', { issue: ISSUE })).holder).toBe(B);
});

test('a live holder hands over or keeps an issue it was asked for', async () => {
	const s = slots();
	await send(s, A, 'issue_open', { slug: 'fix-login', title: 't' });
	await send(s, A, 'issue_take', { issue: ISSUE });
	expect((await send(s, B, 'issue_ask', { issue: ISSUE, reason: 'I have the fix' })).request.by).toBe(B);
	const asked = (await read(s, A))[0];
	expect([asked.from, asked.type, asked.body.event, asked.body.text]).toEqual([B, 'issue', 'asked', 'I have the fix']);
	await refused(() => send(s, B, 'issue_hand_over', { issue: ISSUE }), 'acme/api@b does not hold');
	const kept = await send(s, A, 'issue_keep', { issue: ISSUE, reason: 'almost done' });
	expect(kept.holder).toBe(A);
	expect(kept.request).toBeNull();
	expect((await read(s, B))[0].body).toEqual({ issue: ISSUE, event: 'kept', text: 'almost done' });
	await send(s, B, 'issue_ask', { issue: ISSUE, reason: 'please' });
	const handed = await send(s, A, 'issue_hand_over', { issue: ISSUE });
	expect(handed.holder).toBe(B);
	expect(handed.request).toBeNull();
	await refused(() => send(s, B, 'issue_hand_over', { issue: ISSUE }), 'no one has asked');
});

test('asking needs a live holder', async () => {
	const s = slots();
	await send(s, A, 'issue_open', { slug: 'fix-login', title: 't' });
	await refused(() => send(s, B, 'issue_ask', { issue: ISSUE, reason: 'r' }), 'has no live holder; take it instead');
});

test('the holder releases and comments reach the holder', async () => {
	const s = slots();
	await send(s, A, 'issue_open', { slug: 'fix-login', title: 't' });
	await send(s, A, 'issue_take', { issue: ISSUE });
	await send(s, USER, 'issue_comment', { issue: ISSUE, text: 'looks right' });
	expect((await read(s, A))[0].body.event).toBe('commented');
	await refused(() => send(s, B, 'issue_release', { issue: ISSUE }), 'does not hold');
	expect((await send(s, A, 'issue_release', { issue: ISSUE })).holder).toBeNull();
});

test('only an explicit close ends an issue and a closed one cannot be taken', async () => {
	const s = slots();
	await send(s, A, 'issue_open', { slug: 'fix-login', title: 't' });
	await send(s, A, 'issue_take', { issue: ISSUE });
	s.bus.updateSession('sa', { ended: '2026-01-01T00:00:00+00:00' });
	expect(s.bus.issue(ISSUE)!.state).toBe('held');
	expect(s.bus.issue(ISSUE)!.holder).toBe(A);
	const closed = await send(s, USER, 'issue_close', { issue: ISSUE, note: 'fixed in 1a2b3c' });
	expect([closed.state, closed.holder, closed.closed_by]).toEqual(['closed', null, USER]);
	await refused(() => send(s, B, 'issue_take', { issue: ISSUE }), 'is closed');
});

test('issues are listed by repo, state, and holder', async () => {
	const s = slots();
	await send(s, A, 'issue_open', { slug: 'one', title: 't' });
	await send(s, A, 'issue_open', { slug: 'two', title: 't' });
	await send(s, OTHER, 'issue_open', { slug: 'three', title: 't' });
	await send(s, A, 'issue_take', { issue: 'acme/api#one' });
	await send(s, A, 'issue_close', { issue: 'acme/api#two', note: 'n' });
	const listed = async (f: Record<string, unknown>) => (await send(s, A, 'issues', f)).issues.map((i: Answer) => i.issue);
	expect(await listed({ repo: 'acme/api' })).toEqual(['acme/api#one', 'acme/api#two']);
	expect(await listed({ state: 'open' })).toEqual(['acme/web#three']);
	expect(await listed({ state: 'held' })).toEqual(['acme/api#one']);
	expect(await listed({ holder: A })).toEqual(['acme/api#one']);
});

test('anyone opens an issue held by a slot of its repo, their own or another', async () => {
	const s = slots();
	expect((await send(s, A, 'issue_open', { slug: 'tidy-up', title: 'Tidy the router', holder: A })).holder).toBe(A);
	expect((await send(s, OTHER, 'issue_open', { slug: 'for-b', title: 't', repo: 'acme/api', holder: B })).holder).toBe(B);
	await refused(() => send(s, A, 'issue_open', { slug: 'wrong', title: 't', holder: OTHER }), 'works in another repo');
	expect(s.bus.issue('acme/api#wrong')).toBeNull();
});

test('anyone assigns a free issue to a slot of its repo', async () => {
	const s = slots();
	await send(s, A, 'issue_open', { slug: 'fix-login', title: 't' });
	expect((await send(s, USER, 'issue_assign', { issue: ISSUE, to: B })).holder).toBe(B);
	await refused(() => send(s, OTHER, 'issue_assign', { issue: ISSUE, to: A }), 'held by acme/api@b, which has an agent running');
	await refused(() => send(s, A, 'issue_assign', { issue: 'acme/web#nope', to: A }), 'works in another repo');
});

async function order(system: System, repo = 'acme/api'): Promise<string[]> {
	return (await send(system, USER, 'issues', { repo, state: 'open' })).issues.map((i: Answer) => i.slug);
}

/** Three open issues in acme/api, in the order opened, and one in acme/web. */
async function three(): Promise<System> {
	const s = slots();
	for (const slug of ['one', 'two', 'three']) await send(s, USER, 'issue_open', { slug, title: slug, repo: 'acme/api' });
	await send(s, USER, 'issue_open', { slug: 'elsewhere', title: 'e', repo: 'acme/web' });
	return s;
}

test("a new issue goes last in its repo's order", async () => {
	const s = await three();
	expect(await order(s)).toEqual(['one', 'two', 'three']);
	expect(await order(s, 'acme/web')).toEqual(['elsewhere']);
});

test('an issue moves to the top, or one place up or down', async () => {
	const s = await three();
	await send(s, USER, 'issue_move', { issue: 'acme/api#three', to: 'top' });
	expect(await order(s)).toEqual(['three', 'one', 'two']);
	await send(s, A, 'issue_move', { issue: 'acme/api#two', to: 'up' });
	expect(await order(s)).toEqual(['three', 'two', 'one']);
	await send(s, USER, 'issue_move', { issue: 'acme/api#three', to: 'down' });
	expect(await order(s)).toEqual(['two', 'three', 'one']);
	await send(s, USER, 'issue_move', { issue: 'acme/api#one', to: 'down' });
	await send(s, USER, 'issue_move', { issue: 'acme/api#two', to: 'up' });
	expect(await order(s)).toEqual(['two', 'three', 'one']);
	expect(await order(s, 'acme/web')).toEqual(['elsewhere']);
});

test('a closed issue does not move', async () => {
	const s = await three();
	await send(s, USER, 'issue_close', { issue: 'acme/api#one', note: 'done' });
	await refused(() => send(s, USER, 'issue_move', { issue: 'acme/api#one', to: 'top' }), 'closed');
});

test('a held issue does not move, and once released goes last in the open order', async () => {
	const s = await three();
	await send(s, A, 'issue_take', { issue: 'acme/api#one' });
	expect(await order(s)).toEqual(['two', 'three']);
	await refused(() => send(s, USER, 'issue_move', { issue: 'acme/api#one', to: 'top' }), 'is held; only open issues are ordered');
	await send(s, A, 'issue_release', { issue: 'acme/api#one' });
	expect(await order(s)).toEqual(['two', 'three', 'one']);
});

test('the state follows the holder on every write, and its time when it changes', async () => {
	const s = slots();
	const opened = await send(s, A, 'issue_open', { slug: 'fix-login', title: 't' });
	expect(opened.state).toBe('open');
	s.bus.changeIssue(ISSUE, (i) => (i.state_at = '2000-01-01T00:00:00+00:00'));
	s.bus.changeIssue(ISSUE, (i) => (i.state = 'held'));
	expect([s.bus.issue(ISSUE)!.state, s.bus.issue(ISSUE)!.state_at]).toEqual(['open', '2000-01-01T00:00:00+00:00']);
	s.bus.changeIssue(ISSUE, (i) => (i.holder = A));
	expect(s.bus.issue(ISSUE)!.state).toBe('held');
	expect(s.bus.issue(ISSUE)!.state_at).not.toBe('2000-01-01T00:00:00+00:00');
	s.bus.changeIssue(ISSUE, (i) => (i.state = 'closed'));
	expect([s.bus.issue(ISSUE)!.state, s.bus.issue(ISSUE)!.holder]).toEqual(['closed', null]);
});

test('an issue saved open with a holder loads held, its state time from its close or its opening', () => {
	const at = '2026-01-01T00:00:00+00:00';
	expect(issue({ repo: 'acme/api', slug: 'x', title: 't', opened_by: USER, opened_at: at, state: 'open', holder: A })).toMatchObject({ state: 'held', state_at: at });
	expect(issue({ repo: 'acme/api', slug: 'x', title: 't', opened_by: USER, state: 'closed', closed_at: at })).toMatchObject({ state: 'closed', state_at: at });
});

test('open issues list by rank, then held and closed ones newest first', () => {
	const make = (slug: string, fields: Record<string, unknown>) => issue({ repo: 'acme/api', slug, title: slug, opened_by: USER, ...fields });
	const listed = [
		make('closed-old', { state: 'closed', state_at: '2026-01-01T00:00:00+00:00' }),
		make('held-old', { holder: A, state_at: '2026-01-01T00:00:00+00:00' }),
		make('open-second', { rank: 1 }),
		make('closed-new', { state: 'closed', state_at: '2026-01-03T00:00:00+00:00' }),
		make('held-new', { holder: B, state_at: '2026-01-02T00:00:00+00:00' }),
		make('open-first', { rank: 0 })
	].sort(issueOrder).map((i) => i.slug);
	expect(listed).toEqual(['open-first', 'open-second', 'held-new', 'held-old', 'closed-new', 'closed-old']);
});

test('taking with no issue named takes the first free one in order', async () => {
	const s = await three();
	await send(s, USER, 'issue_move', { issue: 'acme/api#three', to: 'top' });
	await send(s, USER, 'issue_assign', { issue: 'acme/api#one', to: B });
	expect((await send(s, A, 'issue_take')).issue).toBe('acme/api#three');
	expect((await send(s, A, 'issue_take')).issue).toBe('acme/api#two');
	await refused(() => send(s, A, 'issue_take'), 'no open issue in acme/api is free');
	expect((await send(s, OTHER, 'issue_take')).issue).toBe('acme/web#elsewhere');
	await refused(() => send(s, USER, 'issue_take'), 'name the issue');
});

test('an issue keeps links to its work outside the bus: given at opening, added once per url, and removed', async () => {
	const s = slots();
	const JIRA = 'https://acme.atlassian.net/browse/WEB-142';
	await send(s, A, 'issue_open', { slug: 'web-142', title: 'WEB-142 Tests', links: [{ label: 'Jira ticket WEB-142', url: JIRA }, { label: 'again', url: JIRA }] });
	const at = 'acme/api#web-142';
	expect(s.bus.issue(at)!.links).toMatchObject([{ label: 'Jira ticket WEB-142', url: JIRA, by: A }]);
	await send(s, B, 'issue_link', { issue: at, label: 'Confluence plan', url: 'https://acme.atlassian.net/wiki/x' });
	await send(s, B, 'issue_link', { issue: at, label: 'Confluence plan, again', url: 'https://acme.atlassian.net/wiki/x' });
	expect(s.bus.issue(at)!.links.map((l) => l.label)).toEqual(['Jira ticket WEB-142', 'Confluence plan']);
	await send(s, USER, 'issue_link', { issue: at, label: 'x', url: 'https://acme.atlassian.net/wiki/x', remove: true });
	expect(s.bus.issue(at)!.links.map((l) => l.label)).toEqual(['Jira ticket WEB-142']);
	await refused(() => send(s, USER, 'issue_link', { issue: at, label: 'x', url: 'https://nowhere.example/a', remove: true }), 'has no link');
	await expect(send(s, A, 'issue_link', { issue: at, label: 'plain', url: 'http://acme.example/a' })).rejects.toThrow(/https/);
});
