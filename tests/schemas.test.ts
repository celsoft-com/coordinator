import { expect, test } from 'vitest';
import { fieldError } from '../src/lib/schemas/check';
import { IssueAddress, IssueTitle, Slug } from '../src/lib/schemas/issue';
import { isRepo, Repo } from '../src/lib/schemas/repo';
import { SETTINGS, SETTINGS_SCHEMA } from '../src/lib/schemas/settings';
import { describeSettings } from '../src/lib/service-dark/lib/settings.js';
import { Commit, Link } from '../src/lib/schemas/text';
import { Branch, caseClash, isBranch, Slot, Track } from '../src/lib/schemas/track';
import { isBranchName } from '../src/lib/server/model';

const branches = ['main', 'fix-login', 'web/login', 'Fix-Login', 'v1.2', 'a_b', 'x@y'];
const notBranches = ['', '-x', '/x', 'x/', 'a..b', 'a//b', '.x', 'a/.b', 'x.lock', 'a.lock/b', 'x.', 'a b', 'a~b', 'a^b', 'a:b', 'a?b', 'a*b', 'a[b', 'a\\b', 'a@{b', '@', 'HEAD', 'a\tb'];

// check-ref-format --branch reads @ and HEAD as the branch checked out, but git branch refuses either as a name.
test('a branch passes the shared schema exactly when git takes it', () => {
	for (const b of [...branches, ...notBranches]) expect([b, isBranch(b)]).toEqual([b, b !== 'HEAD' && b !== '@' && isBranchName(b)]);
	expect(Branch.safeParse('main').success).toBe(true);
});

test('a track is a branch of at most 100 characters, any case', () => {
	expect(fieldError(Track, 'Web/Login')).toBe('');
	expect(fieldError(Track, 'x'.repeat(101))).toMatch(/^A track is a git branch name of at most 100 characters/);
	expect(fieldError(Track, 'a..b')).toMatch(/no \.\. or \/\//);
});

test('a track differing only by case from a known one clashes', () => {
	expect(caseClash('Fix-login', ['fix-login', 'other'])).toBe('fix-login');
	expect(caseClash('fix-login', ['fix-login'])).toBeNull();
});

test('slots, issues, and repos parse their parts', () => {
	expect(Slot.safeParse('acme/api@web/login').success).toBe(true);
	expect(fieldError(Slot, 'acme/api@a..b')).toBe("'acme/api@a..b' is not a slot, org/repo@track");
	expect(IssueAddress.safeParse('acme/api#fix-login').success).toBe(true);
	expect(IssueAddress.safeParse('field-validation').success).toBe(false);
	expect(Slug.safeParse('login-').success).toBe(false);
	expect(Slug.safeParse('x'.repeat(40)).success).toBe(true);
	expect(Slug.safeParse('x'.repeat(41)).success).toBe(false);
});

test("a repo's org follows GitHub's rule, and its name is at most 100 characters", () => {
	for (const ok of ['acme/api', 'Widgetco/central-state', 'a-b/x.y_z']) expect(Repo.safeParse(ok).success).toBe(true);
	for (const bad of ['a_b/x', 'a.b/x', '-a/x', 'a-/x', 'a--b/x', `${'a'.repeat(40)}/x`, `a/${'x'.repeat(101)}`, 'a/..', 'a/x.git', 'a/b/c'])
		expect([bad, isRepo(bad)]).toEqual([bad, false]);
});

test('a title is one line of at most 120 characters, trimmed', () => {
	expect(IssueTitle.parse('  Fix login  ')).toBe('Fix login');
	expect(fieldError(IssueTitle, 'a\nb')).toBe('A title is one line.');
	expect(fieldError(IssueTitle, 'x'.repeat(121))).toBe('A title is at most 120 characters.');
	expect(fieldError(IssueTitle, '  ')).toBe('A title is empty.');
});

test('a link is an https URL and a commit is a hash', () => {
	expect(Link.safeParse('https://claude.ai/artifact/x').success).toBe(true);
	for (const bad of ['http://x.test/', 'x', 'javascript:alert(1)']) expect(fieldError(Link, bad)).toBe('A link is an https URL.');
	expect(Commit.safeParse('47463e0').success).toBe(true);
	for (const bad of ['abc12', 'xyz1234', 'a'.repeat(41)]) expect(Commit.safeParse(bad).success).toBe(false);
});

test('settings carry their bounds for the page as well as the server', () => {
	expect(fieldError(SETTINGS.wake_budget.schema, 0)).toBe('At least 1.');
	expect(fieldError(SETTINGS.wake_budget.schema, 12)).toBe('');
	expect(fieldError(SETTINGS.wake_budget.schema, Number('x'))).toBe('A whole number.');
	expect(fieldError(SETTINGS.development_root.schema, '')).toBe('Name a folder.');
});

test('the settings schema gives the kit\'s Settings every setting once, in its category, with its unit and default', () => {
	const categories = describeSettings(SETTINGS_SCHEMA);
	expect(categories.map((c) => [c.id, c.title, c.icon])).toEqual([['agents', 'Agents', 'users'], ['throttle', 'Throttle', 'activity']]);
	const all = categories.flatMap((c) => c.settings);
	expect(all.map((s) => s.key).sort()).toEqual(Object.keys(SETTINGS).sort());
	expect(all.find((s) => s.key === 'wake_budget')).toMatchObject({ kind: 'number', unit: 'per hour', default: 12, min: 1, max: 120 });
	expect(all.find((s) => s.key === 'development_root')).toMatchObject({ kind: 'text', mono: true, default: '~/Development' });
	expect(all.find((s) => s.key === 'console')).toMatchObject({ kind: 'boolean', category: 'agents' });
});

test("an Action's task and an Event Handler's text take any length", async () => {
	const { ProfileActionSchema, ProfileHandlerSchema } = await import('../src/lib/schemas/profiles');
	const long = 'x'.repeat(20_000);
	expect(ProfileActionSchema.safeParse({ name: 'a', label: 'A', view: 'repo', task: long }).success).toBe(true);
	expect(ProfileHandlerSchema.safeParse({ name: 'h', event: 'landed', text: long }).success).toBe(true);
});
