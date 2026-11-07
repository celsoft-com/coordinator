/** Skills by source: the shipped base and extra, folders the user attaches, and the groups installed for Claude by npx skills
 * and as marketplace plugins, each read live; profiles choose from them, and an agent gets one plugin per source, In Place. */

import { mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { USER } from '../src/lib/server/model';
import { ROOT } from '../src/lib/server/paths';
import type { System } from '../src/lib/server/system';
import { fromFile, toFile } from '../src/lib/server/records';
import { attachedSkills, installedGroups, type SkillFolder } from '../src/lib/server/userSkills';
import { makeSystem, refusal, skillFolder } from './helpers';
import { tmpPath } from './tmp';

const API = 'acme/api';
const SHIPPED: SkillFolder[] = [
	{ name: 'git-workflow', kind: 'default', description: 'git', path: '/shipped/default/skills/git-workflow' },
	{ name: 'serve', kind: 'extra', description: 'serve', path: '/shipped/extra/skills/serve' }
];

/** A home with npx skills installs from two sources and one marketplace plugin. */
function installedHome(home: string): void {
	const npx: [string, string][] = [['mattpocock/skills', 'grilling'], ['mattpocock/skills', 'code-review'], ['github/gh-stack', 'gh-stack']];
	for (const [, name] of npx) skillFolder(join(home, '.agents', 'skills', name), `${name}, from npx.`);
	writeFileSync(join(home, '.agents', '.skill-lock.json'), JSON.stringify({ skills: { ...Object.fromEntries(npx.map(([source, name]) => [name, { source }])), gone: { source: 'x/y' } } }));
	const plugin = join(home, '.claude', 'plugins', 'cache', 'm', 'onboard', '1.0.0');
	skillFolder(join(plugin, 'skills', 'onboarding'), 'Onboard.');
	writeFileSync(join(home, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'onboard@m': [{ installPath: plugin }], 'empty@m': [{ installPath: join(home, 'none') }] } }));
}

function world() {
	const tmp = tmpPath();
	const home = join(tmp, 'home');
	mkdirSync(join(home, '.claude', 'plugins'), { recursive: true });
	installedHome(home);
	const { system } = makeSystem(tmp, undefined, { skills: () => SHIPPED, installed: () => installedGroups(home) });
	const dev = system.config.developmentPath();
	const ours = join(dev, 'repos', 'acme', 'skills');
	skillFolder(join(ours, 'skills', 'api-style'), 'How acme writes APIs.');
	skillFolder(join(ours, 'skills', 'code-review'), "acme's own review.");
	const save = (kind: string, name: string, change: Record<string, unknown>) => system.messaging.send(USER, 'profile_save', { kind, name, change });
	const remove = (kind: string, name: string) => system.messaging.send(USER, 'profile_delete', { kind, name });
	return { system, tmp, home, dev, ours, save, remove };
}

const launched = (system: System, id: string) => JSON.parse(readFileSync(join(system.launcher.state, 'agents', id, 'launch.json'), 'utf8')) as string[];
const pluginDirs = (argv: string[]) => argv.flatMap((a, i) => (argv[i - 1] === '--plugin-dir' ? [a] : []));

test('a folder is one skill, a folder of skills, or a repo with a skills/ folder', () => {
	const tmp = tmpPath();
	skillFolder(join(tmp, 'one'), 'One.');
	skillFolder(join(tmp, 'many', 'a'), 'A.');
	skillFolder(join(tmp, 'many', 'b'), 'B.');
	skillFolder(join(tmp, 'repo', 'skills', 'c'), 'C.');
	mkdirSync(join(tmp, 'many', 'not-a-skill'));
	expect(attachedSkills(join(tmp, 'one')).map((s) => s.name)).toEqual(['one']);
	expect(attachedSkills(join(tmp, 'many')).map((s) => s.name)).toEqual(['a', 'b']);
	expect(attachedSkills(join(tmp, 'repo'))).toEqual([{ name: 'c', kind: 'attached', description: 'C.', path: join(tmp, 'repo', 'skills', 'c') }]);
});

test("installed groups: one per npx skills source and per marketplace plugin with skills, never the coordinator's own", () => {
	const home = join(tmpPath(), 'home');
	mkdirSync(join(home, '.claude', 'plugins'), { recursive: true });
	installedHome(home);
	skillFolder(join(home, '.claude', 'skills', 'mine'), 'Mine.');
	const groups = installedGroups(home);
	expect(groups.map((g) => [g.name, g.kind, g.origin, g.skills.map((k) => k.name)])).toEqual([
		['github-gh-stack', 'npx', 'github/gh-stack', ['gh-stack']],
		['mattpocock-skills', 'npx', 'mattpocock/skills', ['code-review', 'grilling']],
		['onboard', 'plugin', 'onboard@m', ['onboarding']]
	]);
	expect(installedGroups(join(tmpPath(), 'nobody'))).toEqual([]);
	expect(ROOT).not.toBe(homedir());
});

test('attaching anchors the path, and refuses a missing folder, one with no skill, one outside home, and a taken name', async () => {
	const w = world();
	await w.save('attachment', 'acme', { description: "acme's skills", path: w.ours });
	expect(w.system.bus.skills().attachments.acme.path).toBe('$DEVELOPMENT/repos/acme/skills');
	expect((await refusal(() => w.save('attachment', 'gone', { path: join(w.dev, 'nope') }))).message).toMatch(/no folder/);
	mkdirSync(join(w.dev, 'empty'));
	expect((await refusal(() => w.save('attachment', 'empty', { path: join(w.dev, 'empty') }))).message).toMatch(/no skill in/);
	expect((await refusal(() => w.save('attachment', 'rel', { path: 'repos/acme' }))).message).toMatch(/not a full path/);
	const outside = skillFolder(join(tmpPath(), 'loose'), 'Loose.');
	expect((await refusal(() => w.save('attachment', 'loose', { path: outside }))).message).toMatch(/outside your home folder/);
	for (const taken of ['base', 'extra', 'mattpocock-skills'])
		expect((await refusal(() => w.save('attachment', taken, { path: w.ours }))).message).toMatch(/exists; choose another name/);
});

test('the Skills tab lists every source with its skills; a name repeats across sources', async () => {
	const w = world();
	await w.save('attachment', 'acme', { path: w.ours });
	const v = w.system.skills.view();
	expect(v.skill_groups.map((g) => [g.name, g.source, g.skills])).toEqual([
		['base', 'default', ['git-workflow']], ['extra', 'extra', ['serve']], ['acme', 'attached', ['api-style', 'code-review']],
		['github-gh-stack', 'npx', ['gh-stack']], ['mattpocock-skills', 'npx', ['code-review', 'grilling']], ['onboard', 'plugin', ['onboarding']]
	]);
	expect(v.skill_groups.find((g) => g.name === 'mattpocock-skills')).toMatchObject({ origin: 'mattpocock/skills' });
	expect(v.skills.filter((s) => s.name === 'code-review').map((s) => s.group)).toEqual(['acme', 'mattpocock-skills']);
	expect(v.profiles[0]).toMatchObject({ name: 'base', base: true, skills: { base: 'all' } });
});

test('a profile chooses all of a source or some of its skills; an agent gets base, then each, one plugin per source', async () => {
	const w = world();
	await w.save('attachment', 'acme', { path: w.ours });
	await w.save('profile', 'review', { skills: { acme: ['code-review'], 'mattpocock-skills': 'all', extra: 'none' } });
	await w.save('profile', 'onboard', { skills: { onboard: ['onboarding'] } });
	await w.system.repos.summaries();
	await w.system.messaging.send(USER, 'repo_settings', { repo: API, settings: { profiles: ['review', 'onboard'] } });
	const s = await w.system.launcher.start('free', 'work', 'do it', USER, API);
	const plugins = pluginDirs(launched(w.system, s.id)).filter((p) => p.includes('user-skills'));
	const root = join(w.system.launcher.state, 'agents', s.id, 'user-skills');
	expect(plugins).toEqual(['acme', 'coordinator', 'mattpocock-skills', 'onboard'].map((n) => join(root, n)));
	const links = (n: string) => readdirSync(join(root, n, 'skills')).sort();
	expect(links('coordinator')).toEqual(['git-workflow']);
	expect(links('acme')).toEqual(['code-review']);
	expect(links('mattpocock-skills')).toEqual(['code-review', 'grilling']);
	expect(readlinkSync(join(root, 'acme', 'skills', 'code-review'))).toBe(join(w.ours, 'skills', 'code-review'));
	expect(JSON.parse(readFileSync(join(root, 'onboard', '.claude-plugin', 'plugin.json'), 'utf8')).name).toBe('onboard');
});

test('base is never changed, a repo never lists it, and a profile names only sources that exist', async () => {
	const w = world();
	expect((await refusal(() => w.save('profile', 'base', { description: 'mine' }))).message).toMatch(/never edited/);
	expect((await refusal(() => w.remove('profile', 'base'))).message).toMatch(/never deleted/);
	expect((await refusal(() => w.save('profile', 'p', { skills: { nowhere: 'all' } }))).message).toMatch(/no skill group nowhere/);
	expect((await refusal(() => w.save('profile', 'p', { skills: { base: ['git-workflow'] } }))).message).toMatch(/base already/);
	await w.save('profile', 'p', { skills: { extra: 'all' } });
	await w.system.repos.summaries();
	expect((await refusal(() => w.system.messaging.send(USER, 'repo_settings', { repo: API, settings: { profiles: ['base'] } }))).message).toMatch(/base profile first/);
	expect((await refusal(() => w.system.messaging.send(USER, 'repo_settings', { repo: API, settings: { profiles: ['p', 'p'] } }))).message).toMatch(/listed twice/);
	expect(w.system.skills.resolve(API, w.system.types.free, null).skills.map((k) => k.name)).toEqual(['git-workflow']);
});

test('a detached or missing folder: detach is refused while a profile takes from it; a gone folder is flagged and its skills skipped', async () => {
	const w = world();
	await w.save('attachment', 'acme', { path: w.ours });
	await w.save('profile', 'review', { skills: { acme: ['api-style'] } });
	await w.system.repos.summaries();
	await w.system.messaging.send(USER, 'repo_settings', { repo: API, settings: { profiles: ['review'] } });
	expect((await refusal(() => w.remove('attachment', 'acme'))).message).toMatch(/used by review/);
	rmSync(w.ours, { recursive: true });
	expect(w.system.skills.view().skill_groups.find((g) => g.name === 'acme')).toMatchObject({ missing: true, skills: [] });
	expect(w.system.skills.resolve(API, w.system.types.free, null).skills.map((k) => k.name)).toEqual(['git-workflow']);
	await w.save('profile', 'review', { skills: {} });
	await w.remove('attachment', 'acme');
	expect(w.system.bus.skills().attachments).toEqual({});
});

test('folders lists the folders inside one under ~, from ~, for the user alone', async () => {
	const w = world();
	const was = process.env.HOME;
	process.env.HOME = w.home;
	const home = w.system.bus.anchors().home;
	const mine = join(home, 'mine');
	mkdirSync(join(mine, 'b'), { recursive: true });
	mkdirSync(join(mine, 'a'));
	mkdirSync(join(mine, '.hidden'));
	writeFileSync(join(mine, 'file.txt'), '');
	try {
		const at = '~/' + mine.slice(home.length + 1);
		const out = (await w.system.messaging.send(USER, 'folders', { path: at })) as { path: string; entries: { name: string; path: string }[] };
		expect(out.path).toBe(at);
		expect(out.entries.map((e) => [e.name, e.path]).sort()).toEqual([['a', `${at}/a`], ['b', `${at}/b`]]);
		expect((await refusal(() => w.system.messaging.send(USER, 'folders', { path: '/' }))).message).toMatch(/outside your home folder/);
		expect((await refusal(() => w.system.messaging.send('acme/api@work', 'folders', { path: '~' }))).message).toMatch(/only user/);
	} finally {
		process.env.HOME = was;
	}
});

test('an attached folder is a record file: TOML, its name the file name, its path anchored', () => {
	const record = { name: 'acme', description: "acme's skills", path: '$DEVELOPMENT/repos/acme/skills' };
	const text = toFile('attachment', record);
	expect(text).toContain('path = "$DEVELOPMENT/repos/acme/skills"');
	expect(fromFile('attachment', 'acme', text)).toEqual(record);
	expect(() => fromFile('attachment', 'abs', 'path = "/Users/someone/skills"\n')).toThrow(/never an absolute one/);
});
