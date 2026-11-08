/** The document store: every HTML document agents publish, kept for good in the Home and served by its identity, its scope (an
 * issue) and its name there. Each document is a folder, state/docs/<org>/<repo>/<slug>/<name>/, holding its record (doc.json)
 * and one folder per version (1/, 2/, ...). A publish replaces the newest version until the issue's work lands, and adds the next
 * one after, so each version is the document as one landing left it, and the newest the one being worked on. Its files are served behind a random key of its own, since
 * the sandboxed frame that shows them carries no cookie. */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { docPath, type DocId } from '../schemas/doc';
import { Refused } from './model';
import { now } from './paths';

export const DOC_FORMAT = 1;
/** The most one version may hold, all its files together. */
export const MAX_BYTES = 64 * 1024 * 1024;
const ENTRY = 'index.html';
const RECORD = 'doc.json';

const VersionSchema = z.object({ n: z.number().int().positive(), by: z.string(), at: z.string() });

export const DocRecordSchema = z.object({
	format: z.number().int().max(DOC_FORMAT, 'a document record newer than this coordinator'),
	issue: z.string(),
	name: z.string(),
	title: z.string(),
	by: z.string(),
	key: z.string(),
	created_at: z.string(),
	versions: z.array(VersionSchema).min(1)
});
export type DocRecord = z.infer<typeof DocRecordSchema>;

export class Docs {
	/** Where pages are served from, such as https://mac.tailnet.ts.net:8787/, set once the server knows; links are made with it. */
	base = '';

	constructor(readonly root: string) {}

	private folder(d: DocId): string {
		const [repo, slug] = d.issue.split('#');
		return join(this.root, ...repo.split('/'), slug, d.name);
	}

	get(d: DocId): DocRecord | null {
		const file = join(this.folder(d), RECORD);
		if (!existsSync(file)) return null;
		return DocRecordSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
	}

	/** An issue's documents, newest first. */
	of(issue: string): DocRecord[] {
		const [repo, slug] = issue.split('#');
		const dir = join(this.root, ...repo.split('/'), slug);
		if (!existsSync(dir)) return [];
		return readdirSync(dir)
			.map((name) => this.get({ issue, name }))
			.filter((d): d is DocRecord => !!d)
			.sort((a, b) => updatedAt(b).localeCompare(updatedAt(a)));
	}

	/** Copy a page, or a folder with an index.html, into a document, making the document when it is new: as its next version when
	 * its newest is older than landedAt (the issue's latest landing), else in place of its newest. The copy is made beside its
	 * place and renamed in, so a failure leaves the newest version as it was. */
	publish(actor: string, d: DocId, title: string, source: string, landedAt: string | null = null): DocRecord {
		const from = resolve(source);
		if (!existsSync(from)) throw new Refused(`nothing is at ${source}`);
		const isDir = statSync(from).isDirectory();
		if (isDir && !existsSync(join(from, ENTRY))) throw new Refused(`${source} has no ${ENTRY}, the page a document opens on`);
		const size = isDir ? sizeOf(from) : statSync(from).size;
		if (size > MAX_BYTES) throw new Refused(`${source} holds ${Math.ceil(size / 1024 / 1024)}MB; a document version holds at most ${MAX_BYTES / 1024 / 1024}MB`);
		const folder = this.folder(d);
		const known = this.get(d);
		const newest = known?.versions.at(-1);
		const replace = !!newest && (!landedAt || newest.at > landedAt);
		const n = replace ? newest!.n : (newest?.n ?? 0) + 1;
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		const temp = join(folder, `.${n}.tmp`);
		rmSync(temp, { recursive: true, force: true });
		try {
			if (isDir) cpSync(from, temp, { recursive: true, filter: (p) => !lstatSync(p).isSymbolicLink() });
			else {
				mkdirSync(temp, { mode: 0o700 });
				cpSync(from, join(temp, ENTRY));
			}
			if (replace) rmSync(join(folder, String(n)), { recursive: true, force: true });
			renameSync(temp, join(folder, String(n)));
		} catch (e) {
			rmSync(temp, { recursive: true, force: true });
			throw e;
		}
		const at = now();
		const record: DocRecord = known
			? { ...known, title, versions: [...known.versions.filter((v) => v.n !== n), { n, by: actor, at }] }
			: { format: DOC_FORMAT, issue: d.issue, name: d.name, title, by: actor, key: randomBytes(24).toString('base64url'), created_at: at, versions: [{ n, by: actor, at }] };
		writeFileSync(join(folder, RECORD), JSON.stringify(record, null, 1), { mode: 0o600 });
		return record;
	}

	/** The file a frame asks for, behind the document's key, in one of its versions; null for a wrong key, version, or path. */
	file(d: DocId, key: string, version: number, path: string): string | null {
		const record = this.get(d);
		if (!record || !sameKey(record.key, key) || !record.versions.some((v) => v.n === version)) return null;
		const dir = join(this.folder(d), String(version));
		const file = resolve(dir, path || ENTRY);
		if (relative(dir, file).split(sep)[0] === '..' || !existsSync(file)) return null;
		return statSync(file).isDirectory() ? (existsSync(join(file, ENTRY)) ? join(file, ENTRY) : null) : file;
	}

	/** The folder a version was kept in, for an agent revising it. */
	versionFolder(record: DocRecord, version = latest(record)): string {
		return join(this.folder(record), String(version));
	}

	/** The document's own page, on the address the server is reached at. */
	link(record: DocId): string {
		return this.base ? new URL(docPath(record).slice(1), this.base).href : docPath(record);
	}

	/** Where a version's frame loads it from: the page's own path, then its key and version. It names index.html, since a folder's
	 * trailing slash is dropped by the router, and the page's relative paths must resolve inside its version. */
	frame(record: DocRecord, version = latest(record)): string {
		return `${docPath(record)}/f/${record.key}/${version}/${ENTRY}`;
	}
}

export const latest = (record: DocRecord) => record.versions.at(-1)!.n;
export const updatedAt = (record: DocRecord) => record.versions.at(-1)!.at;

function sameKey(a: string, b: string): boolean {
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
}

function sizeOf(dir: string): number {
	let total = 0;
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		const stat = lstatSync(p);
		total += stat.isDirectory() ? sizeOf(p) : stat.isFile() ? stat.size : 0;
	}
	return total;
}

