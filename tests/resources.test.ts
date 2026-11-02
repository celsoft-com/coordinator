/** This Mac's resources: sampled from sysctl and the home volume, and taken again only when the last sample is stale. */

import { homedir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { cached, sample, swapUsed } from '../src/lib/server/resources';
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

test('a sample is reused for five seconds, however many ask, and a failed one is null', async () => {
	vi.useFakeTimers();
	try {
		let taken = 0;
		const r = { swap: 0 } as Resources;
		const take = cached(async () => (taken++, r));
		expect(await take()).toBe(r);
		await take();
		expect(taken).toBe(1);
		vi.advanceTimersByTime(5001);
		await take();
		expect(taken).toBe(2);
		expect(await cached(async () => { throw new Error('no sysctl'); })()).toBeNull();
	} finally {
		vi.useRealTimers();
	}
});
