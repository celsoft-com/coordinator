/** The machine's resources: sampled from sysctl and the home volume by a job that runs with the server. */

import { homedir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { memoryUsed, ResourceJob, sample, swapUsed } from '../src/lib/server/resources';
import type { Resources } from '../src/lib/view';

test('swap in use reads from vm.swapusage in any unit', () => {
	expect(swapUsed('total = 2048.00M  used = 1024.00M  free = 1024.00M  (encrypted)')).toBe(2 ** 30);
	expect(swapUsed('total = 4.00G  used = 1.50G  free = 2.50G  (encrypted)')).toBe(1.5 * 2 ** 30);
	expect(swapUsed('total = 0.00M  used = 0.00M  free = 0.00M  (encrypted)')).toBe(0);
});

/** vm_stat on a Mac with 16 KB pages: 6 GB of app memory (less 1 GB purgeable), 3 GB wired, 4 GB compressed. */
const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                4969.
Pages active:                            147200.
Pages inactive:                          139931.
Pages wired down:                        196608.
Pages purgeable:                          65536.
File-backed pages:                        88212.
Anonymous pages:                         393216.
Pages stored in compressor:              535696.
Pages occupied by compressor:            262144.
`;

test('memory in use reads from vm_stat as Activity Monitor counts it: app memory, wired, and compressed', () => {
	expect(memoryUsed(VM_STAT)).toBe(12 * 2 ** 30);
});

test('a sample is memory and its pressure, swap, the home volume, and load, in GB', async () => {
	const asked: string[][] = [];
	const r = await sample(async (names) => (asked.push(names), ['2', String(16 * 2 ** 30), 'total = 2048.00M  used = 512.00M  free = 1536.00M']), homedir(), async () => VM_STAT);
	expect(asked[0]).toEqual(['kern.memorystatus_vm_pressure_level', 'hw.memsize', 'vm.swapusage']);
	expect(r.memory).toEqual({ available: 4, total: 16, pressure: 'warning' });
	expect(r.swap).toBe(0.5);
	expect(r.disk.free).toBeGreaterThan(0);
	expect(r.disk.total).toBeGreaterThan(r.disk.free);
	expect(r.load.cores).toBeGreaterThan(0);
	expect((await sample(async () => ['9', String(2 ** 30), ''], homedir(), async () => VM_STAT)).memory).toEqual({ available: 0, total: 1, pressure: 'unknown' });
});

test('the real Mac samples', async () => {
	const r = await sample();
	expect(r.memory.total).toBeGreaterThan(0);
	expect(['normal', 'warning', 'critical']).toContain(r.memory.pressure);
	expect(r.memory.available).toBeGreaterThan(0);
	expect(r.memory.available).toBeLessThan(r.memory.total);
});

test('the job keeps the latest sample while it runs, whether or not anyone asks, and null when sampling fails', async () => {
	vi.useFakeTimers();
	try {
		let taken = 0;
		const job = new ResourceJob(async () => ({ swap: ++taken }) as Resources);
		expect(job.latest).toBeNull();
		let stopped = false;
		const running = job.run(() => stopped);
		await vi.advanceTimersByTimeAsync(0);
		expect(job.latest!.swap).toBe(1);
		await vi.advanceTimersByTimeAsync(5000);
		expect(job.latest!.swap).toBe(2);
		stopped = true;
		await vi.advanceTimersByTimeAsync(5000);
		await running;
		expect(taken).toBe(2);
		const failing = new ResourceJob(async () => { throw new Error('no sysctl'); });
		await failing.step();
		expect(failing.latest).toBeNull();
	} finally {
		vi.useRealTimers();
	}
});
