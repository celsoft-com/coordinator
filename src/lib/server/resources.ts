/** This Mac's resources, as the sidebar shows them: available memory and macOS's pressure level, swap in use, free disk
 * on the volume holding Sean's files, and load against cores. Sampled when the page asks, at most every few seconds. */

import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import { availableParallelism, homedir, loadavg } from 'node:os';
import { promisify } from 'node:util';
import type { Pressure, Resources } from '../view';
import { get } from './log';

const LOG = get('resources');
const FRESH_MS = 5000;
const GB = 2 ** 30;
const PRESSURE: Record<string, Pressure> = { '1': 'normal', '2': 'warning', '4': 'critical' };
const UNIT: Record<string, number> = { K: 2 ** 10, M: 2 ** 20, G: 2 ** 30 };
const NAMES = ['kern.memorystatus_vm_pressure_level', 'kern.memorystatus_level', 'hw.memsize', 'vm.swapusage'];

/** sysctl's values for the names, one per name, in order. */
export type Sysctl = (names: string[]) => Promise<string[]>;

/** The latest sample, or null when it could not be taken. */
export type Sampler = () => Promise<Resources | null>;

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

/** A sampler that takes a new sample only when the last is older than FRESH_MS, however many pages poll. */
export function cached(take: () => Promise<Resources> = () => sample()): Sampler {
	let last: { at: number; got: Promise<Resources | null> } | null = null;
	return () => {
		if (!last || Date.now() - last.at > FRESH_MS)
			last = {
				at: Date.now(),
				got: take().catch((e: Error) => (LOG.warning('sampling resources failed: %s', e.message), null))
			};
		return last.got;
	};
}
