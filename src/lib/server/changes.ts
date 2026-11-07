/** Change Summaries: each repo's history of landings, one JSON line per landing appended to its own file under the Home's
 * state/changes/<org>/<repo>.jsonl, never in bus.json and rewritten whole only when its repo is renamed, so it grows without slowing the bus. A page
 * is read from the file's end, newest first. Without a folder (tests), the history is kept in memory. */

import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ChangeSchema, type Change } from './model';

export const PAGE_SIZE = 20;
const CHUNK = 64 * 1024;

export interface ChangesPage {
	changes: Change[];
	more: boolean;
}

export class Changes {
	private memory = new Map<string, Change[]>();
	private lastId = new Map<string, number>();

	constructor(readonly dir: string | null) {}

	/** Append one landing's summary to its repo's history, numbered after the last. */
	add(change: Omit<Change, 'id'>): Change {
		const id = this.last(change.repo) + 1;
		const out = ChangeSchema.parse({ ...change, id });
		this.lastId.set(change.repo, id);
		const file = this.file(change.repo);
		if (!file) this.memory.set(change.repo, [...(this.memory.get(change.repo) ?? []), out]);
		else {
			mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
			appendFileSync(file, JSON.stringify(out) + '\n', { mode: 0o600 });
		}
		return out;
	}

	/** Up to size summaries newest first, those numbered below before when it is given, and whether older ones remain. */
	page(repo: string, before: number | null = null, size = PAGE_SIZE): ChangesPage {
		const wanted = (c: Change) => before === null || c.id < before;
		const file = this.file(repo);
		if (!file) {
			const all = (this.memory.get(repo) ?? []).filter(wanted).reverse();
			return { changes: all.slice(0, size), more: all.length > size };
		}
		const found: Change[] = [];
		for (const c of this.backwards(file)) {
			if (!wanted(c)) continue;
			if (found.length === size) return { changes: found, more: true };
			found.push(c);
		}
		return { changes: found, more: false };
	}

	/** Every summary whose commit is one of commits, oldest first: the landings in a git range. Each named by a short hash
	 * is matched by prefix. */
	within(repo: string, commits: Set<string>): Change[] {
		const file = this.file(repo);
		const all = file ? [...this.backwards(file)].reverse() : (this.memory.get(repo) ?? []);
		const hashes = [...commits];
		return all.filter((c) => c.commit && (commits.has(c.commit) || hashes.some((h) => h.startsWith(c.commit!))));
	}

	/** Move a repo's history to its new name, each summary's repo and slot renamed: the one time a history is written whole. */
	rename(from: string, to: string): void {
		const moved = (c: Change): Change => ({ ...c, repo: to, slot: c.slot.startsWith(`${from}@`) ? to + c.slot.slice(from.length) : c.slot });
		const [source, target] = [this.file(from), this.file(to)];
		this.lastId.delete(from);
		this.lastId.delete(to);
		if (!source || !target) {
			const kept = this.memory.get(from);
			this.memory.delete(from);
			if (kept) this.memory.set(to, kept.map(moved));
			return;
		}
		if (!existsSync(source)) return;
		if (existsSync(target)) throw new Error(`${to} already has a history at ${target}`);
		const lines = [...this.backwards(source)].reverse().map((c) => JSON.stringify(moved(c)) + '\n');
		mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
		writeFileSync(target, lines.join(''), { mode: 0o600 });
		rmSync(source);
	}

	private last(repo: string): number {
		const known = this.lastId.get(repo);
		if (known !== undefined) return known;
		const file = this.file(repo);
		const newest = file ? this.backwards(file).next().value : this.memory.get(repo)?.at(-1);
		return newest ? newest.id : 0;
	}

	private file(repo: string): string | null {
		return this.dir ? join(this.dir, ...repo.split('/')) + '.jsonl' : null;
	}

	/** The file's records from its last line back, reading it in chunks from the end; a line that does not parse is skipped. */
	private *backwards(file: string): Generator<Change> {
		if (!existsSync(file)) return;
		const fd = openSync(file, 'r');
		try {
			let at = fstatSync(fd).size;
			let rest = Buffer.alloc(0);
			while (at > 0) {
				const size = Math.min(CHUNK, at);
				at -= size;
				const chunk = Buffer.alloc(size);
				readSync(fd, chunk, 0, size, at);
				rest = Buffer.concat([chunk, rest]);
				let nl = rest.lastIndexOf(10);
				while (nl !== -1) {
					const parsed = parse(rest.subarray(nl + 1));
					rest = rest.subarray(0, nl);
					if (parsed) yield parsed;
					nl = rest.lastIndexOf(10);
				}
			}
			const first = parse(rest);
			if (first) yield first;
		} finally {
			closeSync(fd);
		}
	}
}

function parse(line: Buffer): Change | null {
	const text = line.toString('utf8').trim();
	if (!text) return null;
	try {
		return ChangeSchema.parse(JSON.parse(text));
	} catch {
		return null;
	}
}
