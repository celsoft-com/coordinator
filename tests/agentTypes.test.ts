import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import * as agentTypes from '../src/lib/server/agentTypes';
import { AgentTypeSchema, BadType } from '../src/lib/server/agentTypes';
import { claudeHooks, defaults as claudeDefaults } from '../src/lib/server/herdr/integration';
import { prepare, TSX_LOADER } from '../src/lib/server/launch';
import { ROOT } from '../src/lib/server/paths';
import { tmpPath } from './helpers';

const kindOf = (fields: Record<string, unknown>) => AgentTypeSchema.parse({ name: 't', description: 'd', ...fields });
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

test('an Agent Type is parsed from its front matter', () => {
	const kind = agentTypes.parse('x', '+++\ndescription = "d"\nmodel = "sonnet"\nfiles = ["~/a"]\n+++\nBe good.\n');
	expect([kind.description, kind.model, kind.files, kind.prompt]).toEqual(['d', 'sonnet', ['~/a'], 'Be good.']);
});

test.each([
	['+++\ndescription = "d"\nrole = "boss"\n+++\n', /Unrecognized key: "role"/],
	['+++\ndescription = "d"\nremote_control = true\n+++\n', /Unrecognized key: "remote_control"/],
	['+++\n+++\n', /description: /],
	['+++\ndescription = "d"\npermission_mode = "yolo"\n+++\n', /permission_mode/],
	['+++\ndescription = "d"\nname = "y"\n+++\n', /name comes from the file/],
	['no front matter', /starts with/]
])('a bad Agent Type says why: %s', (text, why) => {
	expect(() => agentTypes.parse('x', text)).toThrow(BadType);
	expect(() => agentTypes.parse('x', text)).toThrow(why);
});

test("the repo's Agent Types all load", () => {
	expect(agentTypes.load()).toHaveProperty('free');
});

test('a free agent is denied pushing and every gh write, so its work reaches GitHub only through the bus', () => {
	const deny: string[] = agentTypes.load().free.settings.permissions.deny;
	for (const rule of ['Bash(git push *)', 'Bash(git * push *)', 'Bash(*gh api *)', 'Bash(*gh pr merge *)', 'Bash(*gh pr create *)', 'Bash(*gh pr close *)', 'Bash(*gh run rerun *)'])
		expect(deny).toContain(rule);
	expect(deny).not.toContain('Bash(gh *)');
});

test('a free agent may read CI logs and PRs with gh, bare or through gh-org, and no read is also denied', () => {
	const { allow, deny } = agentTypes.load().free.settings.permissions as { allow: string[]; deny: string[] };
	for (const read of ['run view', 'pr checks', 'pr view']) {
		expect(allow).toContain(`Bash(gh ${read} *)`);
		expect(allow).toContain(`Bash(*gh-org run * gh ${read} *)`);
	}
	const writes = deny.flatMap((d) => /^Bash\(\*gh (.+) \*\)$/.exec(d)?.[1] ?? []);
	for (const rule of allow) for (const w of writes) expect(rule.includes(`gh ${w} `), `${rule} is denied by ${w}`).toBe(false);
});

test("a free agent's sends are allowed outright, so auto mode's classifier never blocks a bus message", () => {
	const launch = prepare(agentTypes.load().free, { id: '1', track: 'k', token: 'tok', busUrl: 'http://x', state: tmpPath(), task: null, parent: null, catalog: '' });
	expect(json(join(launch.folder, 'settings.json')).permissions.allow).toContain('mcp__bus__send');
});

test('a launch runs exactly the Agent Type', () => {
	const kind = kindOf({ prompt: 'Body.', model: 'sonnet', permission_mode: 'auto', settings: { env: { A: '1' } }, mcp: { other: { command: 'x' } } });
	const launch = prepare(kind, {
		id: '1111-uuid', track: 'fix-login', token: 'tok', busUrl: 'http://127.0.0.1:9', state: tmpPath(), task: 'do it', parent: 'user', catalog: 'The bus catalog.'
	});
	const argv = launch.argv;
	expect(argv[0]).toBe('claude');
	expect(argv.slice(-3)).toEqual(['--name', 'fix-login', 'do it']);
	expect(argv[argv.indexOf('--session-id') + 1]).toBe('1111-uuid');
	expect(argv[argv.indexOf('--model') + 1]).toBe('sonnet');
	expect(argv[argv.indexOf('--permission-mode') + 1]).toBe('auto');
	expect(argv).toContain('--strict-mcp-config');
	expect(argv).not.toContain('--remote-control');
	const mcp = json(join(launch.folder, 'mcp.json')).mcpServers;
	expect(Object.keys(mcp).sort()).toEqual(['bus', 'other']);
	expect(mcp.bus.env.COORD_TOKEN).toBe('tok');
	expect(json(join(launch.folder, 'settings.json')).env).toEqual({ A: '1' });
	const prompt = readFileSync(join(launch.folder, 'prompt.md'), 'utf8');
	expect(prompt.startsWith('Body.')).toBe(true);
	expect(prompt).toContain('The user started you');
	expect(prompt).toContain('Session 1111-uuid');
	expect(prompt.endsWith('The bus catalog.')).toBe(true);
	expect(json(join(launch.folder, 'launch.json'))).toEqual(argv);
});

test("the Port is this checkout's TypeScript Port, run by this Node with tsx", () => {
	const launch = prepare(kindOf({}), { id: '1', track: 'k', token: 'tok', busUrl: 'http://x', state: tmpPath(), task: null, parent: null, catalog: '' });
	const bus = json(join(launch.folder, 'mcp.json')).mcpServers.bus;
	expect(bus.command).toBe(process.execPath);
	expect(bus.args).toEqual(['--import', TSX_LOADER, join(ROOT, 'src', 'port', 'main.ts')]);
	expect(existsSync(new URL(TSX_LOADER))).toBe(true);
});

test('a launch loads no user settings, only its Agent Type\'s shipped plugins and the Agent plugins setting\'s', () => {
	const req = { id: '1111-uuid', track: 'k', token: 'tok', busUrl: 'http://x', state: tmpPath(), task: null, parent: null, catalog: '' };
	const bare = prepare(kindOf({}), req).argv;
	expect(bare[bare.indexOf('--setting-sources') + 1]).toBe('project,local');
	expect(bare).not.toContain('--plugin-dir');
	const free = agentTypes.load().free;
	const argv = prepare(free, { ...req, plugins: ['/mine/skills'] }).argv;
	const dirs = argv.flatMap((a, i) => (argv[i - 1] === '--plugin-dir' ? [a] : []));
	expect(dirs).toEqual([join(ROOT, 'skills', 'agents'), '/mine/skills']);
	expect(existsSync(join(ROOT, 'skills', 'agents', '.claude-plugin', 'plugin.json'))).toBe(true);
	expect(existsSync(join(ROOT, 'skills', 'agents', 'skills', 'plan', 'SKILL.md'))).toBe(true);
});

test('every agent attributes nothing to Claude unless its Agent Type says otherwise', () => {
	const req = { id: '1', track: 'k', token: 'tok', busUrl: 'http://x', state: tmpPath(), task: null, parent: null, catalog: '' };
	for (const kind of Object.values(agentTypes.load()))
		expect(json(join(prepare(kind, req).folder, 'settings.json')).attribution).toEqual({ commit: '', pr: '', sessionUrl: false });
	const own = { commit: 'Mine' };
	expect(json(join(prepare(kindOf({ settings: { attribution: own } }), req).folder, 'settings.json')).attribution).toEqual(own);
});

test("Herdr's hooks are read as installed and given to every agent", () => {
	const tmp = tmpPath();
	const user = join(tmp, 'settings.json');
	const herdrGroup = { matcher: '^(startup|resume)$', hooks: [{ type: 'command', command: 'bash ~/.claude/hooks/herdr-agent-state.sh session' }] };
	writeFileSync(user, JSON.stringify({
		hooks: {
			SessionStart: [herdrGroup, { hooks: [{ type: 'command', command: 'style.sh' }] }],
			Stop: [{ hooks: [{ type: 'command', command: 'other.sh' }] }]
		}
	}));
	expect(claudeHooks(user)).toEqual({ SessionStart: [herdrGroup] });
	claudeDefaults.claudeSettings = user;
	const kind = kindOf({ settings: { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'mine.sh' }] }] }, env: { A: '1' } } });
	const launch = prepare(kind, { id: '1111-uuid', track: 'k', token: 'tok', busUrl: 'http://x', state: tmp, task: null, parent: null, catalog: '' });
	const written = json(join(launch.folder, 'settings.json'));
	expect(written.env).toEqual({ A: '1' });
	expect(written.hooks.SessionStart.map((g: { hooks: { command: string }[] }) => g.hooks[0].command)).toEqual([
		'mine.sh', 'bash ~/.claude/hooks/herdr-agent-state.sh session'
	]);
	expect(claudeHooks(join(tmp, 'missing.json'))).toEqual({});
});

test("the console's launch has only the Skill tool, the console plugin, no Remote Control, and no agent brief", () => {
	const kind = agentTypes.load().console;
	expect([kind.tools, kind.plugins, kind.permission_mode]).toEqual([['Skill'], ['skills/console'], 'dontAsk']);
	const launch = prepare(kind, { id: '1', track: 'console', token: 'tok', busUrl: 'http://x', state: tmpPath(), task: null, parent: null, catalog: 'Cat.' });
	const argv = launch.argv;
	expect(argv[argv.indexOf('--tools') + 1]).toBe('Skill');
	expect(argv.indexOf('--tools')).toBeLessThan(argv.indexOf('--model'));
	expect(argv[argv.indexOf('--plugin-dir') + 1]).toBe(join(ROOT, 'skills', 'console'));
	expect(argv.filter((a) => a === '--plugin-dir')).toHaveLength(1);
	expect(argv).not.toContain('--remote-control');
	expect(argv.slice(-2)).toEqual(['--name', 'console']);
	expect(json(join(launch.folder, 'settings.json')).permissions.allow).toEqual(['mcp__bus__send', 'Skill']);
	const prompt = readFileSync(join(launch.folder, 'prompt.md'), 'utf8');
	expect(prompt).not.toContain('report what you are doing with a status message');
	expect(existsSync(join(ROOT, 'skills', 'console', 'skills', 'bus', 'SKILL.md'))).toBe(true);
});

test('an Agent Type names only Message Types that exist', () => {
	expect(() => agentTypes.parse('x', '+++\ndescription = "d"\nmessages = ["read", "fly"]\n+++\n')).toThrow(/no Message Type fly/);
	expect(agentTypes.parse('x', '+++\ndescription = "d"\nmessages = ["read"]\n+++\n').messages).toEqual(['read']);
});

test("a free agent's own tools may never read or write a .env file", () => {
	const deny: string[] = agentTypes.load().free.settings.permissions.deny;
	for (const tool of ['Read', 'Edit'])
		for (const path of ['**/.env', '**/.env.*', '**/*.secrets']) expect(deny).toContain(`${tool}(${path})`);
});

test('no Agent Type has a path rule Claude Code never matches, since Edit rules cover every tool that writes a file', () => {
	for (const kind of Object.values(agentTypes.load())) {
		const permissions = (kind.settings.permissions ?? {}) as Record<string, unknown>;
		for (const list of ['allow', 'ask', 'deny'])
			for (const rule of (permissions[list] ?? []) as string[])
				expect(rule, `${kind.name} ${list}`).not.toMatch(/^(Write|NotebookEdit|MultiEdit|Glob)\(/);
	}
});
