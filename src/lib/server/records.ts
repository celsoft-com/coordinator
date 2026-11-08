/** Records: the attached folders the user names in the Home, one TOML file each, named for its record. Profiles are kept in
 * Repos (profileFiles.ts); the Home's actions, profiles, and handlers from before are read raw only by the upgrade that moves
 * them. The Home's own .gitignore keeps what the bus records (state/, logs/) and this machine's config out of git. */

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseToml, stringify as toToml } from 'smol-toml';
import { z } from 'zod';
import { AttachmentSchema, PartName, SkillsStateSchema, type RecordProblem, type SkillsState } from '../schemas/profiles';
import { read as readFront } from './frontMatter';

type RecordKind = 'attachment';

/** Each kind's folder in the Home, its field in SkillsState, its file's extension, and the field its body holds. */
export const KINDS = {
	attachment: { dir: 'attachments', field: 'attachments', ext: '.toml', schema: AttachmentSchema }
} as const satisfies Record<RecordKind, { dir: string; field: keyof SkillsState; ext: string; schema: z.ZodType }>;

/** What the Home's .gitignore keeps out of git: itself, what the bus records, and this machine's own config. */
export const GITIGNORE = `# Written by the coordinator at every start. What you make here (attachments/, agents/)
# is yours to commit; the rest is what the bus records and this machine's own settings.
.gitignore
state/
logs/
config.toml
*.bak
*.tmp
`;

/** A record file that could not be read, and why; it is skipped, the rest load. */
export type Problem = RecordProblem;

type AnyRecord = { name: string } & Record<string, unknown>;

/** The file's text for a record: its name is the file's, and an empty or unset optional field is left out. */
export function toFile(_kind: RecordKind, record: AnyRecord): string {
	const data: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(record)) if (k !== 'name' && v !== null && v !== undefined && v !== '') data[k] = v;
	return toToml(data) + '\n';
}

/** The record a file holds, checked by its kind's schema; throws saying why it cannot be read. */
export function fromFile(kind: RecordKind, name: string, text: string): AnyRecord {
	if (!PartName.safeParse(name).success) throw new Error('its name is not lowercase words joined by hyphens');
	let data: Record<string, unknown>;
	try {
		data = parseToml(text) as Record<string, unknown>;
	} catch (e) {
		throw new Error(`it is not TOML: ${(e as Error).message.split('\n')[0]}`);
	}
	if ('name' in data) throw new Error('its name comes from the file name');
	const parsed = (KINDS[kind].schema as z.ZodObject).strict().safeParse({ ...data, name });
	if (!parsed.success) throw new Error(parsed.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ` : '') + i.message).join('; '));
	return parsed.data as AnyRecord;
}

/** A Home's record files. */
export class RecordFiles {
	constructor(readonly home: string) {}

	private file(kind: RecordKind, name: string): string {
		return join(this.home, KINDS[kind].dir, name + KINDS[kind].ext);
	}

	/** Every record in the files, and every file skipped. */
	load(): { skills: SkillsState; problems: Problem[] } {
		const skills = SkillsStateSchema.parse({});
		const problems: Problem[] = [];
		for (const kind of Object.keys(KINDS) as RecordKind[]) {
			const { dir, field, ext } = KINDS[kind];
			const folder = join(this.home, dir);
			if (!existsSync(folder)) continue;
			for (const f of readdirSync(folder).filter((n) => n.endsWith(ext) && !n.startsWith('.')).sort()) {
				try {
					const record = fromFile(kind, f.slice(0, -ext.length), readFileSync(join(folder, f), 'utf8'));
					(skills[field] as Record<string, unknown>)[record.name] = record;
				} catch (e) {
					problems.push({ file: `${dir}/${f}`, detail: (e as Error).message });
				}
			}
		}
		return { skills: SkillsStateSchema.parse(skills), problems };
	}

	/** Write every record that changed from before to after, and remove every one gone; a record the same in both is left
	 * alone, so a file the user wrote by hand keeps its layout until it is changed on the page. */
	write(before: SkillsState, after: SkillsState): void {
		for (const kind of Object.keys(KINDS) as RecordKind[]) {
			const { field, dir } = KINDS[kind];
			const was = before[field] as Record<string, AnyRecord>;
			const now = after[field] as Record<string, AnyRecord>;
			for (const [name, r] of Object.entries(now)) {
				if (JSON.stringify(was[name]) === JSON.stringify(r) && existsSync(this.file(kind, name))) continue;
				mkdirSync(join(this.home, dir), { recursive: true, mode: 0o700 });
				writeFileSync(this.file(kind, name), toFile(kind, r), { mode: 0o600 });
			}
			for (const name of Object.keys(was)) if (!(name in now)) rmSync(this.file(kind, name), { force: true });
		}
	}
}

/** The kinds an upgrade reads as they were stored, before any schema: TOML records, and Markdown ones whose body is a field. */
const RAW = { profiles: 'profiles', skill_groups: 'skill_groups', attachments: 'attachments' } as const;
const RAW_MD = { handlers: 'text', actions: 'task' } as const;

/** The Home's record files as plain data, for an upgrade step to reshape; a file that does not read is left out. */
export function readRaw(home: string): Record<string, Record<string, Record<string, unknown>>> {
	const out: Record<string, Record<string, Record<string, unknown>>> = {};
	for (const [field, dir] of Object.entries(RAW)) {
		const folder = join(home, dir);
		if (!existsSync(folder)) continue;
		for (const f of readdirSync(folder).filter((n) => n.endsWith('.toml') && !n.startsWith('.'))) {
			try {
				(out[field] ??= {})[f.slice(0, -5)] = { ...(parseToml(readFileSync(join(folder, f), 'utf8')) as Record<string, unknown>), name: f.slice(0, -5) };
			} catch { /* left out */ }
		}
	}
	for (const [dir, body] of Object.entries(RAW_MD)) {
		const folder = join(home, dir);
		if (!existsSync(folder)) continue;
		for (const f of readdirSync(folder).filter((n) => n.endsWith('.md') && !n.startsWith('.'))) {
			try {
				const front = readFront(readFileSync(join(folder, f), 'utf8'));
				(out[dir] ??= {})[f.slice(0, -3)] = { ...front.data, [body]: front.body, name: f.slice(0, -3) };
			} catch { /* left out */ }
		}
	}
	return out;
}

/** Keep a copy of the Home's record folders an upgrade reshaped as they were in the format before, then remove those it retires. */
export function retireRaw(home: string, from: number, retire: string[]): void {
	for (const dir of [...Object.values(RAW), ...Object.keys(RAW_MD)]) {
		const folder = join(home, dir);
		if (!existsSync(folder) || dir === 'attachments') continue;
		cpSync(folder, `${folder}.format-${from}.bak`, { recursive: true });
		if (retire.includes(dir)) rmSync(folder, { recursive: true, force: true });
	}
}
