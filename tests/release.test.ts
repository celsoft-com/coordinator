/** The release publishes the tarball pack checked, only when npm lacks its version. */

import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { release, tarballOf } from '../src/pack/release';
import { notRelease } from '../src/pack/releaseCommit';
import { tmpPath } from './helpers';

function npm(published: boolean, publishCode = 0) {
	const calls: string[][] = [];
	const exec = (cmd: string, args: string[]) => {
		calls.push([cmd, ...args]);
		if (args[0] === 'view') return published ? { code: 0, stdout: '"0.2.0"\n' } : { code: 1, stdout: '' };
		return { code: publishCode, stdout: '' };
	};
	return { calls, exec };
}

function packed(): string {
	const out = tmpPath();
	mkdirSync(out, { recursive: true });
	writeFileSync(tarballOf(out, '0.2.0'), '');
	return out;
}

test('a version npm already has is never published again', () => {
	const { calls, exec } = npm(true);
	expect(release('0.2.0', packed(), exec)).toBe('already published');
	expect(calls.map((c) => c[1])).toEqual(['view']);
});

test('a new version publishes the very tarball pack made, with public access', () => {
	const out = packed();
	const { calls, exec } = npm(false);
	expect(release('0.2.0', out, exec)).toBe('published');
	expect(calls.at(-1)).toEqual(['npm', 'publish', tarballOf(out, '0.2.0'), '--access', 'public']);
});

test('a new version with no tarball, or a failed publish, is refused', () => {
	expect(() => release('0.3.0', packed(), npm(false).exec)).toThrow(/run mise run pack first/);
	expect(() => release('0.2.0', packed(), npm(false, 1).exec)).toThrow(/npm publish .* failed/);
});

test('only the commit that changes the version and adds its CHANGELOG.md entry is a release commit', () => {
	const log = '# Changelog\n\n## 0.2.0 (2026-11-08)\n\n- New.\n\n## 0.1.0 (2026-11-07)\n';
	expect(notRelease('0.2.0', '0.1.0', log)).toBeNull();
	expect(notRelease('0.2.0', null, log)).toBeNull();
	expect(notRelease('0.2.0', '0.2.0', log)).toMatch(/stays 0.2.0/);
	expect(notRelease('0.3.0', '0.2.0', log)).toMatch(/newest entry is 0.2.0/);
	expect(notRelease('0.0.0', '0.1.0', '# Changelog\n')).toMatch(/no entry/);
});
