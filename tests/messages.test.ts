import { expect, test } from 'vitest';
import { Catalog, fieldsOf, parse, schemaOf, TYPES } from '../src/lib/server/messages';

test('a body is parsed into its type', () => {
	expect(parse('message', { to: 'acme/api@web/login', text: 'hi' }).body).toEqual({ to: 'acme/api@web/login', text: 'hi' });
	expect(parse('message', { to: 'sean', text: 'hi' }).body.to).toBe('sean');
	expect(parse('start', { type: 'free', track: 'web/login', task: 't' }).body.repo).toBeUndefined();
	expect(() => parse('start', { type: 'free', track: 'a..b', task: 't' })).toThrow(/track: a track must be a git branch name/);
});

test.each([
	['message', { to: 'acme/api@a' }, /text: /],
	['message', { to: 'acme/api@a', text: 'x', from: 'me' }, /Unrecognized key: "from"/],
	['message', { to: 'free-1', text: 'x' }, /is not a slot/],
	['issue_open', { slug: 'Fix Login', title: 't' }, /A slug is 1 to 40 lowercase/],
	['issue_open', { slug: 'fix', title: 't', type: 'epic' }, /type: Invalid option/],
	['issue_take', { issue: 'acme/api@x' }, /is not an issue/],
	['status', { stage: 'planning', text: 3 }, /text: Invalid input: expected string/],
	['status', { text: 'x' }, /stage: /],
	['message', { to: 'acme/api@a', text: '' }, /text: Too small/],
	['shout', {}, /unknown message type 'shout'/]
])('a bad %s body is refused with why', (type, body, why) => {
	expect(() => parse(type, body)).toThrow(why);
});

test('each type publishes its schema from its model', () => {
	const schema = schemaOf(TYPES.start) as { required: string[]; additionalProperties: boolean; properties: Record<string, { description: string }> };
	expect(schema.required).toEqual(['type', 'track', 'task']);
	expect(schema.additionalProperties).toBe(false);
	expect(schema.properties.task.description).toBe('everything the agent needs to do its work');
});

test('the catalog lists types with their fields', () => {
	const text = new Catalog([{ name: 'free', description: 'd' }], ['acme/api@a'], ['acme/api']).render(false);
	expect(text.startsWith('The bus catalog. ')).toBe(true);
	for (const line of [
		'- free: d',
		'- start (type, track, task, repo?, leash?, keep_open?):',
		'- ask (kind, text, about?):',
		'- landed (link, note?, about?):',
		'- read ():',
		'Slots with an agent running now: acme/api@a.',
		'Repos an agent can start in: acme/api.',
		'- issue_ask (issue, reason):',
		'- issue_take (issue?):',
		'- issue_open (slug, title, type?, description?, repo?, holder?):'
	])
		expect(text).toContain(line);
	expect(fieldsOf(TYPES.start)).toContainEqual(['repo', false]);
});
