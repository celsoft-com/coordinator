/** The machine's resources: sampled through systeminformation, Node, and ps by a job that runs with the server. */

import { homedir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { agentMemory, ResourceJob, sample } from '../src/lib/server/resources';
import type { Resources } from '../src/lib/view';

const GB = 2 ** 30;

test('a sample is available memory, swap, the home volume, and load, in GB', async () => {
	const r = await sample(homedir(), async () => ({ total: 16 * GB, available: 4 * GB, swapused: GB / 2 }));
	expect(r.memory).toEqual({ available: 4, total: 16 });
	expect(r.swap).toBe(0.5);
	expect(r.disk.free).toBeGreaterThan(0);
	expect(r.disk.total).toBeGreaterThan(r.disk.free);
	expect(r.load.cores).toBeGreaterThan(0);
});

test('the real machine samples', async () => {
	const r = await sample();
	expect(r.memory.total).toBeGreaterThan(0);
	expect(r.memory.available).toBeGreaterThan(0);
	expect(r.memory.available).toBeLessThan(r.memory.total);
	expect(r.swap).toBeGreaterThanOrEqual(0);
});

test("the real ps finds this process by its arguments, with its memory", async () => {
	const used = await agentMemory([process.argv.slice(1).find((a) => a.length > 8) ?? 'vitest']);
	expect([...used.values()][0]).toBeGreaterThan(0);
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
		const failing = new ResourceJob(async () => { throw new Error('no memory'); });
		await failing.step();
		expect(failing.latest).toBeNull();
	} finally {
		vi.useRealTimers();
	}
});
