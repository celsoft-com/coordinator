/** The resources of the machine the server and its agents run on: available memory and macOS's pressure level, swap in
 * use, free disk on the volume holding Sean's files, and load against cores. A job in the server samples them while it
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
const NAMES = ['kern.memorystatus_vm_pressure_level', 'kern.memorystatus_level', 'hw.memsize', 'vm.swapusage'];

/** sysctl's values for the names, one per name, in order. */
export type Sysctl = (names: string[]) => Promise<string[]>;

const sysctl: Sysctl = async (names) => (await promisify(execFile)('sysctl', ['-n', ...names])).stdout.trim().split('\n');

/** Swap in use, in bytes, from vm.swapusage: "total = 2048.00M  used = 1093.25M  free = 954.75M  (encrypted)". */
export function swapUsed(usage: string): number {
	const m = usage.match(/used = ([\d.]+)([KMG])/);
	return m ? Number(m[1]) * UNIT[m[2]] : 0;
}

export async function sample(ask: Sysctl = sysctl, home = homedir()): Promise<Resources> {
	const [pressure, availablePercent, memsize, swap] = await ask(NAMES);
	const disk = await statfs(home);
	const memory = Number(memsize) / GB;
	return {
		memory: { available: (memory * Number(availablePercent)) / 100, total: memory, pressure: PRESSURE[pressure] ?? 'unknown' },
		swap: swapUsed(swap) / GB,
		disk: { free: (disk.bavail * disk.bsize) / GB, total: (disk.blocks * disk.bsize) / GB },
		load: { now: loadavg()[0], cores: availableParallelism() }
	};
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

	async run(stop: () => boolean): Promise<void> {
		while (!stop()) {
			await this.step();
			await new Promise((r) => setTimeout(r, EVERY_MS));
		}
	}
}
