import { expect, test } from 'vitest';
import { Catalog, fieldsOf, parse, schemaOf, TYPES } from '../src/lib/server/messages';

test('a body is parsed into its type', () => {
	expect(parse('message', { to: 'acme/api@web/login', text: 'hi' }).body).toEqual({ to: 'acme/api@web/login', text: 'hi' });
	expect(parse('message', { to: 'user', text: 'hi' }).body.to).toBe('user');
	expect(parse('start', { type: 'free', track: 'web/login', task: 't' }).body.repo).toBeUndefined();
	expect(() => parse('start', { type: 'free', track: 'a..b', task: 't' })).toThrow(/track: A track is a git branch name/);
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
	['message', { to: 'acme/api@a', text: 'x', about: 'fix-login' }, /about: 'fix-login' is not an issue/],
	['issue_open', { slug: 'fix', title: 'Fix\nlogin' }, /title: A title is one line/],
	['issue_open', { slug: 'fix', title: 'x'.repeat(121) }, /title: A title is at most 120 characters/],
	['issue_open', { slug: 'fix', title: 't', repo: 'acme' }, /repo: Name a repo/],
	['issues', { repo: 'https://github.com/acme/api' }, /repo: Name a repo/],
	['ask', { kind: 'plan', text: 'one\ntwo' }, /text: An ask is one line/],
	['status', { stage: 'building', text: 'x'.repeat(161) }, /text: A status is at most 160 characters/],
	['status', { stage: 'Building' }, /stage: a stage is lowercase snake_case/],
	['stage_add', { name: 'Re Basing', usage: 'u' }, /name: a stage is lowercase snake_case/],
	['issue_plan', { issue: 'acme/api#x', link: 'my plan' }, /link: A link is an https URL/],
	['landed', { commit: 'the PR' }, /commit: A commit is its hash/],
	['landed', { link: 'https://github.com/acme/api/pull/7' }, /Unrecognized key: "link"/],
	['shout', {}, /unknown message type 'shout'/]
])('a bad %s body is refused with why', (type, body, why) => {
	expect(() => parse(type, body)).toThrow(why);
});

test("a field's rule is in the catalog's schema", () => {
	const props = (name: string) => (schemaOf(TYPES[name]) as { properties: Record<string, Record<string, unknown>> }).properties;
	expect(props('stage_add').name.pattern).toBe('^[a-z]+(_[a-z]+){0,2}$');
	expect(props('issue_open').title.maxLength).toBe(120);
	expect(props('landed').commit.pattern).toBe('^[0-9a-f]{7,40}$');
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
		'- start (type, track, task, repo?, profile?, leash?, keep_open?, issue?, also?, existing?):',
		'- ask (kind, text, about?):',
		'- landed (commit?, note?, about?):',
		'- read ():',
		'Slots with an agent running now: acme/api@a.',
		'Repos an agent can start in: acme/api.',
		'- issue_ask (issue, reason):',
		'- issue_take (issue?):',
		'- issue_open (slug, title, type?, description?, repo?, holder?, blocked_by?, links?):'
	])
		expect(text).toContain(line);
	expect(fieldsOf(TYPES.start)).toContainEqual(['repo', false]);
});
