/** Drafting an issue with Haiku: one bare claude call, its answer checked, and a slug free in the repo. */

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { argv, claudeDrafter, claudeGrouper, claudeTrackNamer, draftFree, GROUP_MAX, groupsInput, trackArgv, trackFor, type Draft, type Runner } from '../src/lib/server/drafting';

/** claude's JSON envelope around Haiku's reply text. */
const envelope = (result: string) => JSON.stringify({ type: 'result', result });
const reply = (draft: Partial<Draft>) => envelope(JSON.stringify({ title: 'T', type: 'bug', slug: 's', ...draft }));

test('the call is bare: Haiku, low effort, no tools, MCP servers, settings, skills, or session, from an empty folder', async () => {
	const calls: { argv: string[]; input: string; cwd: string }[] = [];
	const runner: Runner = async (argv, input, cwd) => (calls.push({ argv, input, cwd }), reply({ title: 'Login loops', slug: 'login-loops' }));
	expect(await claudeDrafter(runner)('-the login page loops')).toEqual({ title: 'Login loops', type: 'bug', slug: 'login-loops' });
	const [call] = calls;
	expect(call.input).toBe('-the login page loops');
	expect(call.argv.slice(0, 6)).toEqual(['claude', '-p', '--model', 'haiku', '--effort', 'low']);
	for (const [flag, value] of [['--tools', ''], ['--setting-sources', ''], ['--mcp-config', '{"mcpServers":{}}']])
		expect(call.argv[call.argv.indexOf(flag) + 1]).toBe(value);
	for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'])
		expect(call.argv).toContain(flag);
	// No --json-schema: its tool call costs a second round trip.
	expect(call.argv).not.toContain('--json-schema');
	expect(call.argv).not.toContain('-the login page loops');
	expect(existsSync(call.cwd) && readdirSync(call.cwd)).toEqual([]);
	expect(existsSync(join(call.cwd, 'CLAUDE.md'))).toBe(false);
});

test('a reply that breaks a rule the prompt states is asked for again, told what was wrong', async () => {
	const calls: string[][] = [];
	const answers = [reply({ title: 'x'.repeat(121), slug: 'Fix The Login!' }), reply({ title: '  Login loops  ', slug: 'login-loops' })];
	const draft = await claudeDrafter(async (argv) => (calls.push(argv), answers.shift()!))('text');
	expect(draft).toEqual({ title: 'Login loops', type: 'bug', slug: 'login-loops' });
	expect(calls[0]).not.toContain('--append-system-prompt');
	const told = calls[1][calls[1].indexOf('--append-system-prompt') + 1];
	expect(told).toContain('title: A title is at most 120 characters.');
	expect(told).toContain('slug: A slug is 1 to 40 lowercase letters, digits, or dashes');
});

test('the rules: a slug or track too long is cut to its first words within four words and 24 characters, a title of one line and 120 characters, a track of at least 3 characters', async () => {
	const slug = async (draft: Partial<Draft>) => (await claudeDrafter(async () => reply(draft))('text'))?.slug ?? null;
	expect(await slug({ slug: 'one-two-three-four' })).toBe('one-two-three-four');
	expect(await slug({ slug: 'one-two-three-four-five' })).toBe('one-two-three-four');
	expect(await slug({ slug: 'internal-repo-management' })).toBe('internal-repo-management');
	expect(await slug({ slug: 'internal-repo-managements' })).toBe('internal-repo');
	expect(await slug({ slug: 'refactor-agent-launch-configuration' })).toBe('refactor-agent-launch');
	expect(await slug({ slug: 'x'.repeat(50) })).toBe('x'.repeat(24));
	expect(await slug({ slug: 'login-' })).toBeNull();
	expect(await slug({ title: 'x'.repeat(120) })).toBe('s');
	expect(await slug({ title: 'Login\nloops' })).toBeNull();
	expect(await slug({ title: '   ' })).toBeNull();
	const names = async (track: string) => claudeTrackNamer(async () => envelope(JSON.stringify({ track })))('text');
	expect(await names('sso')).toBe('sso');
	expect(await names('ab')).toBeNull();
	expect(await names('Safari SSO/Login Loop!')).toBeNull();
	expect(await names('safari-sso-login-redirect-loop')).toBe('safari-sso-login');
	expect(await names('internal-repos-management')).toBe('internal-repos');
});

test('a too-long slug is shortened on the first reply, never asked for again', async () => {
	let calls = 0;
	const draft = await claudeDrafter(async () => (calls++, reply({ slug: 'drafting-issue-fails-on-long-slugs' })))('text');
	expect(draft!.slug).toBe('drafting-issue-fails-on');
	expect(calls).toBe(1);
});

test('any failure, asked twice, is no draft: claude refusing, bad JSON, no object, a wrong shape, or empty text', async () => {
	for (const answer of [() => { throw new Error('exit 1'); }, () => 'not json', () => envelope('hi'), () => envelope('{"title": "T", "type": "epic", "slug": "s"}')]) {
		let calls = 0;
		expect(await claudeDrafter(async () => (calls++, answer()))('text')).toBeNull();
		expect(calls).toBe(2);
	}
	expect(await claudeDrafter(async () => reply({}))('   ')).toBeNull();
});

test('a reply wrapped in prose or a code fence still reads, and a bad first reply is asked for again', async () => {
	const fenced = envelope('Here it is:\n```json\n{"title": "Login loops", "type": "bug", "slug": "login-loops"}\n```');
	expect(await claudeDrafter(async () => fenced)('text')).toEqual({ title: 'Login loops', type: 'bug', slug: 'login-loops' });
	const answers = [envelope('Sure, I can help.'), reply({ slug: 'second-try' })];
	expect((await claudeDrafter(async () => answers.shift()!)('text'))!.slug).toBe('second-try');
});

test('slugs to avoid are named in the system prompt', () => {
	const prompt = (a: string[]) => argv(a)[argv(a).indexOf('--system-prompt') + 1];
	expect(prompt([])).not.toContain('taken');
	for (const p of [prompt([]), trackArgv()[trackArgv().indexOf('--system-prompt') + 1]]) {
		expect(p).toContain('descriptive and easy to remember, but leaning short');
		expect(p).toContain('use common abbreviations');
		expect(p).toContain('to 24 lowercase letters');
	}
	expect(prompt(['fix-login', 'login-loop'])).toContain('Not these slugs, which are taken: fix-login, login-loop.');
});

test("a taken slug is drafted again, avoiding every taken one, and numbered only after three tries", async () => {
	const asked: string[][] = [];
	const slugs = ['fix-login', 'login-loop', 'login-fix'];
	const drafter = async (_text: string, avoid: string[] = []) => (asked.push([...avoid]), { title: 'T', type: 'bug' as const, slug: slugs[asked.length - 1] });
	const taken = new Set(['fix-login']);
	expect((await draftFree(drafter, 'text', (s) => taken.has(s)))!.slug).toBe('login-loop');
	expect(asked).toEqual([[], ['fix-login']]);

	asked.length = 0;
	const all = new Set([...slugs, 'login-fix-2']);
	expect((await draftFree(drafter, 'text', (s) => all.has(s)))!.slug).toBe('login-fix-3');
	expect(asked).toEqual([[], ['fix-login'], ['fix-login', 'login-loop']]);
});

test('no draft from Haiku is no draft at all', async () => {
	expect(await draftFree(async () => null, 'text', () => false)).toBeNull();
});

test("an issue's slug is its track when no track has that name, with no call to Haiku", async () => {
	const asked: string[][] = [];
	const namer = async (_text: string, avoid: string[] = []) => (asked.push(avoid), 'never');
	expect(await trackFor(namer, 'fix-login', 'Fix login', () => false)).toEqual({ track: 'fix-login', suggested: false });
	expect(asked).toEqual([]);
});

test('a slug already a track gets a distinctive name from Haiku, told what is taken, free of every track', async () => {
	const asked: string[][] = [];
	const names = ['login-fix', 'safari-sso-login-loop'];
	const namer = async (_text: string, avoid: string[] = []) => (asked.push([...avoid]), names[asked.length - 1]);
	const tracks = new Set(['fix-login', 'login-fix']);
	expect(await trackFor(namer, 'fix-login', 'Login loops', (t) => tracks.has(t))).toEqual({ track: 'safari-sso-login-loop', suggested: true });
	expect(asked).toEqual([['fix-login'], ['fix-login', 'login-fix']]);
	expect(await trackFor(async () => null, 'fix-login', 'Login loops', (t) => tracks.has(t))).toBeNull();
});

test('the track call names what is taken, and its answer is a valid branch or none', async () => {
	const prompt = trackArgv(['fix-login'])[trackArgv(['fix-login']).indexOf('--system-prompt') + 1];
	expect(prompt).toContain('These are taken: fix-login.');
	expect(trackArgv()).toContain('haiku');
	const namer = claudeTrackNamer(async () => envelope('{"track": "safari-sso-loop"}'));
	expect(await namer('Login loops', ['fix-login'])).toBe('safari-sso-loop');
	expect(await claudeTrackNamer(async () => 'nope')('Login loops')).toBeNull();
});

test('the grouping call keeps only the issues it was given, each in one group at most, and groups of two or more', async () => {
	const inputs: string[] = [];
	const issues = ['sso', 'expiry', 'remember', 'csv'].map((slug) => ({ slug, text: `Fix ${slug}` }));
	const grouper = claudeGrouper(async (_argv, input) => (inputs.push(input), envelope(JSON.stringify({ groups: [
		{ issues: ['sso', 'expiry', 'sso', 'made-up'], why: 'Both change the session cookie.' },
		{ issues: ['expiry', 'remember'], why: 'Taken already.' },
		{ issues: ['csv', 'made-up'], why: 'Alone once the unknown slug goes.' }
	] }))));
	expect(await grouper(issues)).toEqual([{ issues: ['sso', 'expiry'], why: 'Both change the session cookie.' }]);
	expect(inputs[0]).toBe(groupsInput(issues));
	expect(await grouper(issues.slice(0, 1))).toEqual([]);
	expect(inputs).toHaveLength(1);
});

test('the grouping call runs on Sonnet, keeps at most GROUP_MAX in a group, and is null when it cannot say', async () => {
	const argvs: string[][] = [];
	const issues = ['a', 'b', 'c', 'd', 'e', 'f'].map((slug) => ({ slug, text: `Fix ${slug}` }));
	const grouper = claudeGrouper(async (argv) => (argvs.push(argv),
		envelope(JSON.stringify({ groups: [{ issues: issues.map((i) => i.slug), why: 'All are quick bug fixes.' }] }))));
	expect((await grouper(issues))![0].issues).toEqual(['a', 'b', 'c', 'd', 'e', 'f'].slice(0, GROUP_MAX));
	expect(argvs[0][argvs[0].indexOf('--model') + 1]).toBe('sonnet');
	expect(argvs[0].join(' ')).toContain('alone never qualifies');
	expect(await claudeGrouper(async () => 'nope')(issues)).toBeNull();
});
