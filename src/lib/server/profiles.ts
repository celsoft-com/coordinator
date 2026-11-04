/** The skills a profile or skill group may name: each folder of the server checkout's harness/skills with a SKILL.md. */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SKILLS } from './paths';

/** Each skill's name and description, from its SKILL.md front matter, by name. */
export function skills(folder: string = SKILLS): { name: string; description: string }[] {
	return readdirSync(folder, { withFileTypes: true })
		.filter((d) => d.isDirectory() && existsSync(join(folder, d.name, 'SKILL.md')))
		.map((d) => {
			const text = readFileSync(join(folder, d.name, 'SKILL.md'), 'utf8');
			const raw = text.match(/^description:\s*(.*)$/m)?.[1].trim() ?? '';
			return { name: d.name, description: raw.startsWith('"') ? (JSON.parse(raw) as string) : raw };
		})
		.sort((a, b) => a.name.localeCompare(b.name));
}
