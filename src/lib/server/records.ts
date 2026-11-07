/** Records: what the user makes in the Home (actions, profiles, skill groups, event handlers, and attached folders), one file each, so a Home
 * can be put under git and a clone that starts its server has them. Actions and handlers are Markdown with TOML front
 * matter, the body their task or text; profiles and skill groups are TOML. A file is named for its record. The Home's own
 * .gitignore keeps what the bus records (state/, logs/) and this machine's config out of git. */

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseToml, stringify as toToml } from 'smol-toml';
import { z } from 'zod';
import {
	ActionSchema, actionVariablesError, AttachmentSchema, type Event, variablesError, HandlerSchema, PartName, ProfileSchema, SkillsStateSchema, type EditableKind, type RecordProblem, type SkillsState
} from '../schemas/profiles';
import { read as readFront, write as writeFront } from './frontMatter';

/** Each kind's folder in the Home, its field in SkillsState, its file's extension, and the field its body holds. */
export const KINDS = {
	action: { dir: 'actions', field: 'actions', ext: '.md', body: 'task', schema: ActionSchema },
	profile: { dir: 'profiles', field: 'profiles', ext: '.toml', body: null, schema: ProfileSchema },
	handler: { dir: 'handlers', field: 'handlers', ext: '.md', body: 'text', schema: HandlerSchema },
	attachment: { dir: 'attachments', field: 'attachments', ext: '.toml', body: null, schema: AttachmentSchema }
} as const satisfies Record<EditableKind, { dir: string; field: keyof SkillsState; ext: string; body: string | null; schema: z.ZodType }>;

/** What the Home's .gitignore keeps out of git: itself, what the bus records, and this machine's own config. */
export const GITIGNORE = `# Written by the coordinator at every start. What you make here (actions/, profiles/, handlers/, attachments/, agents/)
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
export function toFile(kind: EditableKind, record: AnyRecord): string {
	const { body } = KINDS[kind];
	const data: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(record))
		if (k !== 'name' && k !== body && v !== null && v !== undefined && v !== '') data[k] = v;
	if (kind === 'profile') data.handlers = (record.handlers as Record<string, unknown>[]).map((h) => Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined)));
	return body ? writeFront(data, String(record[body] ?? '')) : toToml(data) + '\n';
}

/** The record a file holds, checked by its kind's schema; throws saying why it cannot be read. */
export function fromFile(kind: EditableKind, name: string, text: string): AnyRecord {
	const { body, schema } = KINDS[kind];
	if (!PartName.safeParse(name).success) throw new Error('its name is not lowercase words joined by hyphens');
	let data: Record<string, unknown>;
	if (body) {
		const front = readFront(text);
		if (body in front.data) throw new Error(`its ${body} is the text after the front matter`);
		data = { ...front.data, [body]: front.body };
	} else {
		try {
			data = parseToml(text) as Record<string, unknown>;
		} catch (e) {
			throw new Error(`it is not TOML: ${(e as Error).message.split('\n')[0]}`);
		}
	}
	if ('name' in data) throw new Error('its name comes from the file name');
	const parsed = (schema as z.ZodObject).strict().safeParse({ ...data, name });
	if (!parsed.success) throw new Error(parsed.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ` : '') + i.message).join('; '));
	const record = parsed.data as AnyRecord;
	const bad = kind === 'action' ? actionVariablesError(record.view as 'repo', record.task as string)
		: kind === 'handler' ? variablesError(record.event as Event, record.text as string)
		: kind === 'profile' ? (record.handlers as { event?: Event; text?: string }[]).filter((h) => h.event).map((h) => variablesError(h.event!, h.text!)).find(Boolean) ?? ''
		: '';
	if (bad) throw new Error(bad);
	return record;
}


/** A Home's record files. */
export class RecordFiles {
	constructor(readonly home: string) {}

	private file(kind: EditableKind, name: string): string {
		return join(this.home, KINDS[kind].dir, name + KINDS[kind].ext);
	}

	/** Every record in the files, and every file skipped. */
	load(): { skills: SkillsState; problems: Problem[] } {
		const skills = SkillsStateSchema.parse({});
		const problems: Problem[] = [];
		for (const kind of Object.keys(KINDS) as EditableKind[]) {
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
		for (const kind of Object.keys(KINDS) as EditableKind[]) {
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

/** The kinds an upgrade reads as they were stored, before any schema: the profiles, and the skill groups a Home kept before
 * every source of skills became one. */
const RAW = { profiles: 'profiles', skill_groups: 'skill_groups', attachments: 'attachments' } as const;

/** The Home's profile and skill group files as plain data, for an upgrade step to reshape; a file that is not TOML is left out. */
export function readRaw(home: string): Record<string, Record<string, Record<string, unknown>>> {
	const out: Record<string, Record<string, Record<string, unknown>>> = {};
	for (const [field, dir] of Object.entries(RAW)) {
		const folder = join(home, dir);
		if (!existsSync(folder)) continue;
		for (const f of readdirSync(folder).filter((n) => n.endsWith('.toml') && !n.startsWith('.'))) {
			try {
				(out[field] ??= {})[f.slice(0, -5)] = { ...(parseToml(readFileSync(join(folder, f), 'utf8')) as Record<string, unknown>), name: f.slice(0, -5) };
			} catch { /* left for load to report */ }
		}
	}
	return out;
}

/** Keep a copy of the Home's profile and skill group files as they were in the format before, then remove the skill groups. */
export function retireRaw(home: string, from: number): void {
	for (const dir of [RAW.profiles, RAW.skill_groups]) {
		const folder = join(home, dir);
		if (!existsSync(folder)) continue;
		cpSync(folder, `${folder}.format-${from}.bak`, { recursive: true });
		if (dir === 'skill_groups') rmSync(folder, { recursive: true, force: true });
	}
}
