/** The User Skills the coordinator ships: each folder with a SKILL.md under skills/default/skills (Default Skills) and
 * skills/extra/skills (Extra Skills), the only skills a profile or skill group may name. */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { UserSkill, UserSkillKind } from '../schemas/profiles';
import { SKILL_KINDS } from './paths';

const KINDS: UserSkillKind[] = ['default', 'extra'];

/** Each shipped User Skill's name, kind, description, and folder, from its SKILL.md front matter, by name. */
export function userSkills(root: string = SKILL_KINDS): (UserSkill & { path: string })[] {
	return KINDS.flatMap((kind) => {
		const folder = join(root, kind, 'skills');
		if (!existsSync(folder)) return [];
		return readdirSync(folder, { withFileTypes: true })
			.filter((d) => d.isDirectory() && existsSync(join(folder, d.name, 'SKILL.md')))
			.map((d) => {
				const text = readFileSync(join(folder, d.name, 'SKILL.md'), 'utf8');
				const raw = text.match(/^description:\s*(.*)$/m)?.[1].trim() ?? '';
				return { name: d.name, kind, description: raw.startsWith('"') ? (JSON.parse(raw) as string) : raw, path: join(folder, d.name) };
			});
	}).sort((a, b) => a.name.localeCompare(b.name));
}
