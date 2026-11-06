/** The resources of the machine the server and its agents run on: available memory, swap in use, free disk on the volume
 * holding the user's files, and load against cores, read through systeminformation and Node on any OS. A job in the server
 * samples them while it runs, whether or not a page is open; the sidebar shows the latest sample. */

import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import { availableParallelism, homedir, loadavg } from 'node:os';
import { promisify } from 'node:util';
import si from 'systeminformation';
import type { Resources } from '../view';
import { get } from './log';

const LOG = get('resources');
const EVERY_MS = 5000;
const GB = 2 ** 30;

/** Memory as systeminformation reads it, in bytes. */
export type Memory = () => Promise<{ total: number; available: number; swapused: number }>;

export async function sample(home = homedir(), memory: Memory = () => si.mem()): Promise<Resources> {
	const [mem, disk] = await Promise.all([memory(), statfs(home)]);
	return {
		memory: { available: mem.available / GB, total: mem.total / GB },
		swap: mem.swapused / GB,
		disk: { free: (disk.bavail * disk.bsize) / GB, total: (disk.blocks * disk.bsize) / GB },
		load: { now: loadavg()[0], cores: availableParallelism() }
	};
}

interface Proc {
	pid: number;
	ppid: number;
	rss: number;
	args: string;
}

/** ps's lines as processes: pid, parent, resident memory in KB, and the full command. */
export function parsePs(text: string): Proc[] {
	return text.split('\n').flatMap((line) => {
		const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
		return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), rss: Number(m[3]), args: m[4] }] : [];
	});
}

/** Every process by POSIX ps, the same on macOS and Linux; systeminformation's list drops the arguments of any command with
 * a colon in it, such as claude's, so it cannot find a Session by its id. */
const ps = async () => (await promisify(execFile)('ps', ['-eo', 'pid=,ppid=,rss=,args='], { maxBuffer: 64 * 2 ** 20 })).stdout;

/** The memory each Session's processes use, in bytes: every process whose command names its id (claude runs with
 * --session-id or --resume and the id), and everything those started. */
export async function agentMemory(ids: string[], list: () => Promise<string> = ps): Promise<Map<string, number>> {
	const procs = parsePs(await list());
	const children = new Map<number, Proc[]>();
	for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p]);
	const used = new Map<string, number>();
	for (const id of ids) {
		const tree = new Map<number, Proc>();
		const visit = (p: Proc) => {
			if (tree.has(p.pid)) return;
			tree.set(p.pid, p);
			for (const c of children.get(p.pid) ?? []) visit(c);
		};
		procs.filter((p) => p.args.includes(id)).forEach(visit);
		used.set(id, [...tree.values()].reduce((sum, p) => sum + p.rss * 1024, 0));
	}
	return used;
}

/** The server's job: a new sample every EVERY_MS while it runs. */
export class ResourceJob {
	/** The latest sample, or null before the first or when the last failed. */
	latest: Resources | null = null;

	constructor(private readonly take: () => Promise<Resources> = () => sample()) {}

	async step(): Promise<void> {
		try {
			this.latest = await this.take();
		} catch (e) {
			this.latest = null;
			LOG.warning('sampling resources failed: %s', (e as Error).message);
		}
	}

	/** Sample until stopped, handing each good sample to then. */
	async run(stop: () => boolean, then: (r: Resources) => void = () => {}): Promise<void> {
		while (!stop()) {
			await this.step();
			if (this.latest) then(this.latest);
			await new Promise((r) => setTimeout(r, EVERY_MS));
		}
	}
}
