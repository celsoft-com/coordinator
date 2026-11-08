/** Profile folders: a Profile kept in a Repo is the folder .coord_repo/profiles/<name>/ in it, holding profile.toml (its
 * description, skills, and on_for), and one Markdown file with TOML front matter per Event Handler (handlers/<name>.md, the body
 * its text) and per Action (actions/<name>.md, the body its task), each read in file-name order, which is the order a Profile's
 * handlers of one Event are told. A folder that does not read is skipped and named, the rest load. */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseToml, stringify as toToml } from 'smol-toml';
import { actionVariablesError, PartName, ProfileSchema, variablesError, type Profile, type RecordProblem } from '../schemas/profiles';
import { read as readFront, write as writeFront } from './frontMatter';

/** Where a Repo keeps its Profiles, from its root. */
export const PROFILES_DIR = '.coord_repo/profiles';
const PROFILE_FILE = 'profile.toml';

/** A Profile's files, each path from the Profile's own folder to its text. */
export function toFiles(p: Profile): Record<string, string> {
	const head: Record<string, unknown> = {};
	if (p.description) head.description = p.description;
	head.on_for = p.on_for;
	head.skills = p.skills;
	const files: Record<string, string> = { [PROFILE_FILE]: toToml(head) + '\n' };
	for (const h of p.handlers) files[`handlers/${h.name}.md`] = writeFront({ event: h.event, ...(h.every !== undefined ? { every: h.every } : {}) }, h.text);
	for (const a of p.actions)
		files[`actions/${a.name}.md`] = writeFront({ label: a.label, view: a.view, ...(a.description ? { description: a.description } : {}) }, a.task);
	return files;
}

/** The Profile a folder holds, checked by its schema and its variables; throws saying why it cannot be read. */
export function fromFolder(name: string, folder: string): Profile {
	if (!PartName.safeParse(name).success) throw new Error('its name is not lowercase words joined by hyphens');
	const headFile = join(folder, PROFILE_FILE);
	if (!existsSync(headFile)) throw new Error(`it has no ${PROFILE_FILE}`);
	let head: Record<string, unknown>;
	try {
		head = parseToml(readFileSync(headFile, 'utf8')) as Record<string, unknown>;
	} catch (e) {
		throw new Error(`${PROFILE_FILE} is not TOML: ${(e as Error).message.split('\n')[0]}`);
	}
	if ('name' in head) throw new Error('its name comes from its folder');
	const parts = (dir: 'handlers' | 'actions', body: 'text' | 'task') => mdFiles(join(folder, dir)).map((f) => {
		let front: { data: Record<string, unknown>; body: string };
		try {
			front = readFront(readFileSync(join(folder, dir, f), 'utf8'));
		} catch (e) {
			throw new Error(`${dir}/${f}: ${(e as Error).message}`);
		}
		if (body in front.data || 'name' in front.data) throw new Error(`${dir}/${f}: its ${body} is the text after the front matter, and its name its file's`);
		return { ...front.data, name: f.slice(0, -3), [body]: front.body };
	});
	const parsed = ProfileSchema.strict().safeParse({ ...head, name, handlers: parts('handlers', 'text'), actions: parts('actions', 'task') });
	if (!parsed.success) throw new Error(parsed.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ` : '') + i.message).join('; '));
	const bad = parsed.data.handlers.map((h) => variablesError(h.event, h.text)).find(Boolean) || parsed.data.actions.map((a) => actionVariablesError(a.view, a.task)).find(Boolean);
	if (bad) throw new Error(bad);
	return parsed.data;
}

/** Every Profile in a Repo's checkout, and every folder skipped, its path from the Repo's root. */
export function readRepo(checkout: string): { profiles: Profile[]; problems: RecordProblem[] } {
	const root = join(checkout, PROFILES_DIR);
	const profiles: Profile[] = [];
	const problems: RecordProblem[] = [];
	if (!existsSync(root)) return { profiles, problems };
	for (const d of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name))) {
		try {
			profiles.push(fromFolder(d.name, join(root, d.name)));
		} catch (e) {
			problems.push({ file: `${PROFILES_DIR}/${d.name}`, detail: (e as Error).message });
		}
	}
	return { profiles, problems };
}

/** The files to write, and to remove, to take a Profile's folder from before to after, each path from the Repo's root. */
export function changes(before: Profile | null, after: Profile | null, name: string): Record<string, string | null> {
	const was = before ? toFiles(before) : {};
	const now = after ? toFiles(after) : {};
	const out: Record<string, string | null> = {};
	for (const [f, text] of Object.entries(now)) if (was[f] !== text) out[`${PROFILES_DIR}/${name}/${f}`] = text;
	for (const f of Object.keys(was)) if (!(f in now)) out[`${PROFILES_DIR}/${name}/${f}`] = null;
	return out;
}

function mdFiles(dir: string): string[] {
	return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md') && !f.startsWith('.')).sort() : [];
}
