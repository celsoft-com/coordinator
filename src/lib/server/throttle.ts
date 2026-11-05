/** The throttle's rules, apart from what it does about them: how short memory is in one sample, whether the disk or the
 * load holds new work, and a level that moves only when a sample's level holds. */

import type { Resources } from '../view';
import type { ThrottleLevel } from './model';
import type { Settings } from './settings';

export const ENTER_SAMPLES = 2;
export const LEAVE_MS = 60_000;

const RANK: Record<ThrottleLevel, number> = { ok: 0, soft: 1, hard: 2 };

export const percentOf = (part: number, whole: number) => (whole ? (100 * part) / whole : 0);

/** The lower of two levels. */
export const lower = (a: ThrottleLevel, b: ThrottleLevel): ThrottleLevel => (RANK[a] <= RANK[b] ? a : b);

/** What memoryLevel reads in a sample, beside the soft marks, as the throttle's messages and log say it. */
export function memoryReading(r: Resources, s: Settings): string {
	const available = Math.round(percentOf(r.memory.available, r.memory.total));
	const swap = Math.round(percentOf(r.swap, r.memory.total));
	return (
		`pressure ${r.memory.pressure}, ${r.memory.available.toFixed(1)} GB available (${available}%, soft at ${s.soft_available_percent}%), ` +
		`swap ${r.swap.toFixed(1)} GB (${swap}%, soft at ${s.soft_swap_percent}%)`
	);
}

/** How short memory is in this one sample, by the share of RAM available and swap in use against the marks the bar
 * shows, and macOS's critical pressure level. A warning pressure alone moves nothing, since the bar cannot show it. */
export function memoryLevel(r: Resources, s: Settings): ThrottleLevel {
	const available = percentOf(r.memory.available, r.memory.total);
	const swap = percentOf(r.swap, r.memory.total);
	if (r.memory.pressure === 'critical' || available <= s.hard_available_percent || swap >= s.hard_swap_percent) return 'hard';
	if (available <= s.soft_available_percent || swap >= s.soft_swap_percent) return 'soft';
	return 'ok';
}

export function lowDisk(r: Resources, s: Settings): boolean {
	return percentOf(r.disk.free, r.disk.total) <= s.low_disk_percent;
}

export function highLoad(r: Resources, s: Settings): boolean {
	return r.load.now >= s.high_load_per_core * r.load.cores;
}

/** A level that rises only after ENTER_SAMPLES samples in a row above it, to the lowest of them, and falls only after
 * LEAVE_MS with every sample below it, so one spike or one dip moves nothing. */
export class Steady {
	private above: ThrottleLevel[] = [];
	private belowSince: number | null = null;

	constructor(public level: ThrottleLevel = 'ok') {}

	next(sampled: ThrottleLevel, at: number): ThrottleLevel {
		if (RANK[sampled] > RANK[this.level]) {
			this.belowSince = null;
			this.above.push(sampled);
			if (this.above.length >= ENTER_SAMPLES) {
				this.level = this.above.slice(-ENTER_SAMPLES).reduce((a, b) => (RANK[b] < RANK[a] ? b : a));
				this.above = [];
			}
			return this.level;
		}
		this.above = [];
		if (RANK[sampled] === RANK[this.level]) {
			this.belowSince = null;
			return this.level;
		}
		this.belowSince ??= at;
		if (at - this.belowSince >= LEAVE_MS) {
			this.level = sampled;
			this.belowSince = null;
		}
		return this.level;
	}
}
