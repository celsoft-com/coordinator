/** Drafting an issue with Haiku: one bare claude call, its answer checked, and a slug free in the repo. */

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { argv, claudeDrafter, claudeTrackNamer, draftFree, trackArgv, trackFor, type Draft, type Runner } from '../src/lib/server/drafting';

const reply = (draft: Partial<Draft>) => JSON.stringify({ structured_output: { title: 'T', type: 'bug', slug: 's', ...draft } });

test('the call is bare: Haiku, low effort, no tools, MCP servers, settings, skills, or session, from an empty folder', async () => {
	const calls: { argv: string[]; input: string; cwd: string }[] = [];
	const runner: Runner = async (argv, input, cwd) => (calls.push({ argv, input, cwd }), reply({ title: 'Login loops', slug: 'login-loops' }));
	expect(await claudeDrafter(runner)('-the login page loops')).toEqual({ title: 'Login loops', type: 'bug', slug: 'login-loops' });
	const [call] = calls;
	expect(call.input).toBe('-the login page loops');
	expect(call.argv.slice(0, 6)).toEqual(['claude', '-p', '--model', 'haiku', '--effort', 'low']);
	for (const [flag, value] of [['--tools', ''], ['--setting-sources', ''], ['--mcp-config', '{"mcpServers":{}}']])
		expect(call.argv[call.argv.indexOf(flag) + 1]).toBe(value);
	for (const flag of ['--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--json-schema'])
		expect(call.argv).toContain(flag);
	expect(call.argv).not.toContain('-the login page loops');
	expect(existsSync(call.cwd) && readdirSync(call.cwd)).toEqual([]);
	expect(existsSync(join(call.cwd, 'CLAUDE.md'))).toBe(false);
});

test("a slug Haiku gets wrong is made valid, and a title is kept to a line", async () => {
	const draft = await claudeDrafter(async () => reply({ title: `  ${'x'.repeat(200)}  `, slug: 'Fix The Login!' }))('text');
	expect(draft).toEqual({ title: 'x'.repeat(120), type: 'bug', slug: 'fix-the-login' });
});

test('any failure is no draft: claude refusing, bad JSON, a wrong shape, or empty text', async () => {
	for (const runner of [async () => { throw new Error('exit 1'); }, async () => 'not json', async () => JSON.stringify({ result: 'hi' })] as Runner[])
		expect(await claudeDrafter(runner)('text')).toBeNull();
	expect(await claudeDrafter(async () => reply({}))('   ')).toBeNull();
});

test('slugs to avoid are named in the system prompt', () => {
	const prompt = (a: string[]) => argv(a)[argv(a).indexOf('--system-prompt') + 1];
	expect(prompt([])).not.toContain('taken');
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

test('the track call names what is taken, and its answer is always a valid branch', async () => {
	const prompt = trackArgv(['fix-login'])[trackArgv(['fix-login']).indexOf('--system-prompt') + 1];
	expect(prompt).toContain('These are taken: fix-login.');
	expect(trackArgv()).toContain('haiku');
	const namer = claudeTrackNamer(async () => JSON.stringify({ structured_output: { track: 'Safari SSO/Login Loop!' } }));
	expect(await namer('Login loops', ['fix-login'])).toBe('safari-sso-login-loop');
	expect(await claudeTrackNamer(async () => 'nope')('Login loops')).toBeNull();
});
