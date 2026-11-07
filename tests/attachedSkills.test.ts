/** Attached and Available Skills: folders the user attaches and the skills Claude has in ~/.claude/skills, listed with their
 * kind, named by groups and profiles like shipped ones, and linked into an agent's user-skills plugin In Place. */

import { mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { USER } from '../src/lib/server/model';
import { ROOT } from '../src/lib/server/paths';
import type { System } from '../src/lib/server/system';
import { fromFile, toFile } from '../src/lib/server/records';
import { attachedSkills, availableSkills, type SkillFolder } from '../src/lib/server/userSkills';
import { makeSystem, refusal, skillFolder } from './helpers';
import { tmpPath } from './tmp';

const API = 'acme/api';
const SHIPPED: SkillFolder[] = [
	{ name: 'git-workflow', kind: 'default', description: 'git', path: '/shipped/default/skills/git-workflow' },
	{ name: 'serve', kind: 'extra', description: 'serve', path: '/shipped/extra/skills/serve' }
];

function world() {
	const tmp = tmpPath();
	const claude = join(tmp, 'claude-skills');
	mkdirSync(claude, { recursive: true });
	const { system } = makeSystem(tmp, undefined, { skills: () => SHIPPED, available: () => availableSkills(claude) });
	const dev = system.config.developmentPath();
	const ours = join(dev, 'repos', 'acme', 'skills');
	skillFolder(join(ours, 'skills', 'api-style'), 'How acme writes APIs.');
	skillFolder(join(ours, 'skills', 'serve'), "acme's own serve.");
	skillFolder(join(claude, 'grilling'), 'Grill the plan.');
	skillFolder(join(claude, 'api-style'), 'An older api-style.');
	const save = (kind: string, name: string, change: Record<string, unknown>) => system.messaging.send(USER, 'profile_save', { kind, name, change });
	const remove = (kind: string, name: string) => system.messaging.send(USER, 'profile_delete', { kind, name });
	return { system, tmp, claude, dev, ours, save, remove };
}

const launched = (system: System, id: string) => JSON.parse(readFileSync(join(system.launcher.state, 'agents', id, 'launch.json'), 'utf8')) as string[];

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

test("Available Skills follow links, skip broken ones, and leave out the coordinator's own", () => {
	const tmp = tmpPath();
	const elsewhere = skillFolder(join(tmp, 'agents', 'teach'), 'Teach.');
	mkdirSync(join(tmp, 'claude'));
	symlinkSync(elsewhere, join(tmp, 'claude', 'teach'));
	symlinkSync(join(tmp, 'gone'), join(tmp, 'claude', 'broken'));
	symlinkSync(join(ROOT, 'skills', 'default', 'skills', 'github'), join(tmp, 'claude', 'github'));
	expect(availableSkills(join(tmp, 'claude')).map((s) => [s.name, s.kind])).toEqual([['teach', 'available']]);
});

test('attaching anchors the path, and refuses a missing folder, one with no skill, and one outside home', async () => {
	const w = world();
	await w.save('attachment', 'acme', { description: "acme's skills", path: w.ours });
	expect(w.system.bus.skills().attachments.acme.path).toBe('$DEVELOPMENT/repos/acme/skills');
	expect((await refusal(() => w.save('attachment', 'gone', { path: join(w.dev, 'nope') }))).message).toMatch(/no folder/);
	mkdirSync(join(w.dev, 'empty'));
	expect((await refusal(() => w.save('attachment', 'empty', { path: join(w.dev, 'empty') }))).message).toMatch(/no skill in/);
	expect((await refusal(() => w.save('attachment', 'rel', { path: 'repos/acme' }))).message).toMatch(/not a full path/);
	const outside = skillFolder(join(tmpPath(), 'loose'), 'Loose.');
	expect((await refusal(() => w.save('attachment', 'loose', { path: outside }))).message).toMatch(/outside your home folder/);
	await w.save('attachment', 'home', { path: '$DEVELOPMENT/repos/acme/skills/skills/api-style' });
	expect(w.system.bus.skills().attachments.home.path).toBe('$DEVELOPMENT/repos/acme/skills/skills/api-style');
});

test('every skill is listed with its kind; a name already taken is listed not used, by Default, Extra, Attached, Available', async () => {
	const w = world();
	await w.save('attachment', 'acme', { path: w.ours });
	const v = w.system.skills.view();
	expect(v.skills.map((s) => [s.name, s.kind, s.shadowed_by ?? null])).toEqual([
		['git-workflow', 'default', null], ['serve', 'extra', null],
		['api-style', 'attached', null], ['serve', 'attached', 'extra'],
		['api-style', 'available', 'attached'], ['grilling', 'available', null]
	]);
	expect(v.skills.find((s) => s.name === 'api-style')).toMatchObject({ attachment: 'acme', folder: '$DEVELOPMENT/repos/acme/skills/skills/api-style' });
	expect(v.attachments).toEqual([{ name: 'acme', description: '', path: '$DEVELOPMENT/repos/acme/skills', missing: false, skills: ['api-style', 'serve'] }]);
});

test('a skill reached twice, attached and linked in ~/.claude/skills, is listed once', async () => {
	const w = world();
	rmSync(join(w.claude, 'api-style'), { recursive: true });
	symlinkSync(join(w.ours, 'skills', 'api-style'), join(w.claude, 'api-style'));
	await w.save('attachment', 'acme', { path: w.ours });
	expect(w.system.skills.view().skills.filter((s) => s.name === 'api-style').map((s) => s.kind)).toEqual(['attached']);
});

test('groups and profiles name Attached and Available Skills, and an agent gets them linked In Place', async () => {
	const w = world();
	await w.save('attachment', 'acme', { path: w.ours });
	await w.save('skill_group', 'review', { skills: ['api-style', 'grilling', 'serve'] });
	await w.save('profile', 'api', { skill_groups: ['review'] });
	await w.system.repos.summaries();
	await w.system.messaging.send(USER, 'repo_settings', { repo: API, settings: { profile: 'api' } });
	const s = await w.system.launcher.start('free', 'work', 'do it', USER, API);
	const argv = launched(w.system, s.id);
	const plugin = argv.flatMap((a, i) => (argv[i - 1] === '--plugin-dir' ? [a] : [])).find((p) => p.endsWith('user-skills'))!;
	const links = join(plugin, 'skills');
	expect(readdirSync(links).sort()).toEqual(['api-style', 'git-workflow', 'grilling', 'serve']);
	expect(readlinkSync(join(links, 'api-style'))).toBe(join(w.ours, 'skills', 'api-style'));
	expect(readlinkSync(join(links, 'grilling'))).toBe(join(w.claude, 'grilling'));
	expect(readlinkSync(join(links, 'serve'))).toBe(SHIPPED[1].path);
});

test('a detached or missing folder: detach is refused while used; a gone folder is flagged and its skills skipped', async () => {
	const w = world();
	await w.save('attachment', 'acme', { path: w.ours });
	await w.save('skill_group', 'review', { skills: ['api-style'] });
	expect((await refusal(() => w.remove('attachment', 'acme'))).message).toMatch(/used by the review skill group/);
	rmSync(w.ours, { recursive: true });
	const v = w.system.skills.view();
	expect(v.attachments[0]).toMatchObject({ name: 'acme', missing: true, skills: [] });
	expect(w.system.skills.resolve(API, w.system.types.free, null).skills.map((k) => k.name)).toEqual(['git-workflow']);
	await w.save('skill_group', 'review', { skills: [] });
	await w.remove('attachment', 'acme');
	expect(w.system.bus.skills().attachments).toEqual({});
});

test('an attached folder is a record file: TOML, its name the file name, its path anchored', () => {
	const record = { name: 'acme', description: "acme's skills", path: '$DEVELOPMENT/repos/acme/skills' };
	const text = toFile('attachment', record);
	expect(text).toContain('path = "$DEVELOPMENT/repos/acme/skills"');
	expect(fromFile('attachment', 'acme', text)).toEqual(record);
	expect(() => fromFile('attachment', 'abs', 'path = "/Users/someone/skills"\n')).toThrow(/never an absolute one/);
});
