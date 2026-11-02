/** The machine's resources: sampled from sysctl and the home volume by a job that runs with the server. */

import { homedir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { ResourceJob, sample, swapUsed } from '../src/lib/server/resources';
import type { Resources } from '../src/lib/view';

test('swap in use reads from vm.swapusage in any unit', () => {
	expect(swapUsed('total = 2048.00M  used = 1024.00M  free = 1024.00M  (encrypted)')).toBe(2 ** 30);
	expect(swapUsed('total = 4.00G  used = 1.50G  free = 2.50G  (encrypted)')).toBe(1.5 * 2 ** 30);
	expect(swapUsed('total = 0.00M  used = 0.00M  free = 0.00M  (encrypted)')).toBe(0);
});

test('a sample is memory and its pressure, swap, the home volume, and load, in GB', async () => {
	const asked: string[][] = [];
	const r = await sample(async (names) => (asked.push(names), ['2', '25', String(16 * 2 ** 30), 'total = 2048.00M  used = 512.00M  free = 1536.00M']), homedir());
	expect(asked[0]).toEqual(['kern.memorystatus_vm_pressure_level', 'kern.memorystatus_level', 'hw.memsize', 'vm.swapusage']);
	expect(r.memory).toEqual({ available: 4, total: 16, pressure: 'warning' });
	expect(r.swap).toBe(0.5);
	expect(r.disk.free).toBeGreaterThan(0);
	expect(r.disk.total).toBeGreaterThan(r.disk.free);
	expect(r.load.cores).toBeGreaterThan(0);
	expect((await sample(async () => ['9', '50', String(2 ** 30), ''])).memory.pressure).toBe('unknown');
});

test('the real Mac samples', async () => {
	const r = await sample();
	expect(r.memory.total).toBeGreaterThan(0);
	expect(['normal', 'warning', 'critical']).toContain(r.memory.pressure);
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
