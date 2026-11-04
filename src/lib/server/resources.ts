/** The resources of the machine the server and its agents run on: available memory and macOS's pressure level, swap in
 * use, free disk on the volume holding the user's files, and load against cores. A job in the server samples them while it
 * runs, whether or not a page is open; the sidebar shows the latest sample. */

import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import { availableParallelism, homedir, loadavg } from 'node:os';
import { promisify } from 'node:util';
import type { Pressure, Resources } from '../view';
import { get } from './log';

const LOG = get('resources');
const EVERY_MS = 5000;
const GB = 2 ** 30;
const PRESSURE: Record<string, Pressure> = { '1': 'normal', '2': 'warning', '4': 'critical' };
const UNIT: Record<string, number> = { K: 2 ** 10, M: 2 ** 20, G: 2 ** 30 };
const NAMES = ['kern.memorystatus_vm_pressure_level', 'hw.memsize', 'vm.swapusage'];

/** sysctl's values for the names, one per name, in order. */
export type Sysctl = (names: string[]) => Promise<string[]>;

const sysctl: Sysctl = async (names) => (await promisify(execFile)('sysctl', ['-n', ...names])).stdout.trim().split('\n');

/** Swap in use, in bytes, from vm.swapusage: "total = 2048.00M  used = 1093.25M  free = 954.75M  (encrypted)". */
export function swapUsed(usage: string): number {
	const m = usage.match(/used = ([\d.]+)([KMG])/);
	return m ? Number(m[1]) * UNIT[m[2]] : 0;
}

const vmStat = async () => (await promisify(execFile)('vm_stat')).stdout;

/** Memory in use, in bytes, from vm_stat, as Activity Monitor counts it: app memory (anonymous pages less purgeable
 * ones), wired, and what the compressor occupies. kern.memorystatus_level reads far higher, counting memory macOS could
 * reclaim by compressing as free. */
export function memoryUsed(text: string): number {
	const page = Number(text.match(/page size of (\d+) bytes/)?.[1] ?? 0);
	const pages = (name: string) => Number(text.match(new RegExp(`${name}:\\s+(\\d+)`))?.[1] ?? 0);
	return page * (pages('Anonymous pages') - pages('Pages purgeable') + pages('Pages wired down') + pages('Pages occupied by compressor'));
}

export async function sample(ask: Sysctl = sysctl, home = homedir(), vm: () => Promise<string> = vmStat): Promise<Resources> {
	const [[pressure, memsize, swap], vmText] = await Promise.all([ask(NAMES), vm()]);
	const disk = await statfs(home);
	const memory = Number(memsize) / GB;
	return {
		memory: { available: Math.max(0, memory - memoryUsed(vmText) / GB), total: memory, pressure: PRESSURE[pressure] ?? 'unknown' },
		swap: swapUsed(swap) / GB,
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

const ps = async () => (await promisify(execFile)('ps', ['-axo', 'pid=,ppid=,rss=,args='], { maxBuffer: 64 * 2 ** 20 })).stdout;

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
