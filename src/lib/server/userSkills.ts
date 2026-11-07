/** Where User Skills are read from: the shipped ones under skills/default/skills (Default Skills) and skills/extra/skills
 * (Extra Skills), the skills in a folder the user attached, and the skill groups installed for Claude, by npx skills or as
 * marketplace plugins. */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import type { UserSkill, UserSkillKind } from '../schemas/profiles';
import { ROOT, SKILL_KINDS } from './paths';

/** A User Skill and the folder it is read from. */
export type SkillFolder = Omit<UserSkill, 'folder' | 'group'> & { path: string };

const SHIPPED: UserSkillKind[] = ['default', 'extra'];

const isSkill = (folder: string) => existsSync(join(folder, 'SKILL.md'));

/** The skill in the folder: its name the folder's, its description from its SKILL.md's front matter. */
function skillAt(path: string, name: string, kind: UserSkillKind): SkillFolder {
	const text = readFileSync(join(path, 'SKILL.md'), 'utf8');
	const raw = text.match(/^description:\s*(.*)$/m)?.[1].trim() ?? '';
	let description = raw;
	try {
		if (raw.startsWith('"')) description = JSON.parse(raw) as string;
	} catch { /* left as written */ }
	return { name, kind, description, path };
}

/** Every skill folder directly in the folder, following links; a broken link or a folder with no SKILL.md is not one. */
function skillsUnder(folder: string, kind: UserSkillKind): SkillFolder[] {
	if (!existsSync(folder)) return [];
	return readdirSync(folder)
		.filter((n) => !n.startsWith('.'))
		.filter((n) => {
			try {
				return statSync(join(folder, n)).isDirectory() && isSkill(join(folder, n));
			} catch {
				return false;
			}
		})
		.map((n) => skillAt(join(folder, n), n, kind));
}

const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** Each shipped User Skill, by name. */
export function userSkills(root: string = SKILL_KINDS): SkillFolder[] {
	return SHIPPED.flatMap((kind) => skillsUnder(join(root, kind, 'skills'), kind)).sort(byName);
}

/** The skills in an attached folder: the folder itself when it is one skill, else each skill in it, or in its skills/
 * folder as a collection of skills keeps them. */
export function attachedSkills(folder: string): SkillFolder[] {
	if (isSkill(folder)) return [skillAt(folder, folder.split(sep).filter(Boolean).at(-1)!, 'attached')];
	const direct = skillsUnder(folder, 'attached');
	return (direct.length ? direct : skillsUnder(join(folder, 'skills'), 'attached')).sort(byName);
}

/** A skill group installed outside the system: one npx skills source, or one marketplace plugin, with its skills. */
export interface InstalledGroup {
	name: string;
	kind: 'npx' | 'plugin';
	/** Where it came from: the npx source (org/repo), or the plugin as plugin@marketplace. */
	origin: string;
	skills: SkillFolder[];
}

/** A group name from where it came from: lowercase words joined by hyphens. */
const groupName = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const readJson = (file: string): unknown => {
	try {
		return JSON.parse(readFileSync(file, 'utf8'));
	} catch {
		return null;
	}
};

/** The skill groups installed for Claude: each npx skills source in ~/.agents/.skill-lock.json, its skills where npx put them,
 * and each marketplace plugin in ~/.claude/plugins/installed_plugins.json, its skills in its install folder; never any of the
 * coordinator's own. */
export function installedGroups(home: string = homedir()): InstalledGroup[] {
	const own = realpathSync(ROOT) + sep;
	const ours = (s: SkillFolder) => (realpathSync(s.path) + sep).startsWith(own);
	const lock = readJson(join(home, '.agents', '.skill-lock.json')) as { skills?: Record<string, { source?: string }> } | null;
	const bySource = new Map<string, SkillFolder[]>();
	for (const [name, entry] of Object.entries(lock?.skills ?? {})) {
		const path = [join(home, '.claude', 'skills', name), join(home, '.agents', 'skills', name)].find(isSkill);
		if (!path || !entry.source) continue;
		const skill = skillAt(path, name, 'npx');
		if (!ours(skill)) bySource.set(entry.source, [...(bySource.get(entry.source) ?? []), skill]);
	}
	const npx = [...bySource].map(([origin, skills]): InstalledGroup => ({ name: groupName(origin), kind: 'npx', origin, skills: skills.sort(byName) }));
	const installed = readJson(join(home, '.claude', 'plugins', 'installed_plugins.json')) as { plugins?: Record<string, { installPath?: string }[]> } | null;
	const plugins = Object.entries(installed?.plugins ?? {}).flatMap(([origin, installs]): InstalledGroup[] => {
		const at = installs.at(-1)?.installPath;
		const skills = at ? skillsUnder(join(at, 'skills'), 'plugin').filter((k) => !ours(k)) : [];
		return skills.length ? [{ name: groupName(origin.split('@')[0]), kind: 'plugin', origin, skills: skills.sort(byName) }] : [];
	});
	return [...npx, ...plugins].sort(byName);
}
