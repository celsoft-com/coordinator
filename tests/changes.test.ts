/** Change Summaries: each repo's history, appended to a file of its own and read a page at a time from its end. */

import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Changes, PAGE_SIZE } from '../src/lib/server/changes';
import type { Change } from '../src/lib/server/model';
import { tmpPath } from './tmp';

const change = (repo: string, n: number): Omit<Change, 'id'> => ({
	repo, slot: `${repo}@t${n}`, title: `Change ${n}`, summary: `Summary ${n}`, built: 'x'.repeat(1000), challenges: '', about: null,
	method: 'push', link: `https://github.com/${repo}/commit/${n}`, pr: null, commit: null, commits: 1, revised: false, at: '2026-01-01T00:00:00+00:00'
});

for (const dir of [() => join(tmpPath(), 'changes'), () => null]) {
	test(`pages run newest first, ${PAGE_SIZE} at a time, numbered per repo (${dir() ? 'in files' : 'in memory'})`, () => {
		const where = dir();
		const store = new Changes(where);
		for (let n = 1; n <= 150; n++) store.add(change('acme/api', n));
		store.add(change('acme/web', 1));
		const first = store.page('acme/api');
		expect(first.more).toBe(true);
		expect(first.changes.map((c) => c.id)).toEqual(Array.from({ length: PAGE_SIZE }, (_, i) => 150 - i));
		const last = store.page('acme/api', 11);
		expect(last).toMatchObject({ more: false });
		expect(last.changes.map((c) => c.id)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
		expect(store.page('acme/web').changes.map((c) => [c.id, c.title])).toEqual([[1, 'Change 1']]);
		expect(store.page('acme/none')).toEqual({ changes: [], more: false });
	});
}

test('a new store numbers on from the file, and skips a line that does not parse', () => {
	const dir = join(tmpPath(), 'changes');
	new Changes(dir).add(change('acme/api', 1));
	appendFileSync(join(dir, 'acme', 'api.jsonl'), 'not json\n');
	const again = new Changes(dir);
	expect(again.add(change('acme/api', 2)).id).toBe(2);
	expect(again.page('acme/api').changes.map((c) => c.id)).toEqual([2, 1]);
	expect(readFileSync(join(dir, 'acme', 'api.jsonl'), 'utf8').trim().split('\n')).toHaveLength(3);
});

test("changes over a range answers the landings whose commits are in from..to, oldest first, by git ancestry", async () => {
	const { makeSystem, refusal } = await import('./helpers');
	const { execFileSync } = await import('node:child_process');
	const { USER } = await import('../src/lib/server/model');
	const { system } = makeSystem();
	await system.repos.summaries();
	const path = system.repos.checkout('acme/api');
	const commit = (m: string) => {
		execFileSync('git', ['-C', path, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', m]);
		return execFileSync('git', ['-C', path, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
	};
	const release = commit('release 1.0.0');
	const [a, b] = [commit('feat a'), commit('feat b')];
	execFileSync('git', ['-C', path, 'tag', 'v1.0.0', release]);
	const store = system.landings.changes;
	store.add({ ...change('acme/api', 1), commit: release });
	store.add({ ...change('acme/api', 2), commit: a.slice(0, 7) });
	store.add({ ...change('acme/api', 3), commit: b, method: 'pr', pr: 7 });
	store.add({ ...change('acme/api', 4), commit: null });
	const out = (await system.messaging.send(USER, 'changes', { repo: 'acme/api', from: 'v1.0.0', to: 'main' })) as { changes: Change[]; commits: number };
	expect(out.changes.map((c) => c.title)).toEqual(['Change 2', 'Change 3']);
	expect(out.commits).toBe(2);
	expect((await refusal(() => system.messaging.send(USER, 'changes', { repo: 'acme/api', from: 'v9' , to: 'main' }))).message).toMatch(/v9 names no commit/);
	expect((await refusal(() => system.messaging.send(USER, 'changes', { repo: 'acme/api', to: 'main' }))).message).toMatch(/name from/);
});
