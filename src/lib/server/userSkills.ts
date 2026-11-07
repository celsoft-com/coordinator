/** Where User Skills are read from: the shipped ones under skills/default/skills (Default Skills) and skills/extra/skills
 * (Extra Skills), the skills in a folder the user attached, and the skills Claude has in ~/.claude/skills (Available Skills). */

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

/** The skills Claude has from outside the system, in ~/.claude/skills (where npx skills links a global install), less any
 * of the coordinator's own. */
export function availableSkills(folder: string = join(homedir(), '.claude', 'skills')): SkillFolder[] {
	const own = realpathSync(ROOT) + sep;
	return skillsUnder(folder, 'available').filter((s) => !(realpathSync(s.path) + sep).startsWith(own)).sort(byName);
}
