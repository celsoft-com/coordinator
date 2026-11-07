import { chromium } from '@playwright/test';
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { launch } from './browser';
import { CRASHPAD, sweepCrashDumps } from './crashDumps';
import { removeTmp, tmpPath } from './tmp';

afterAll(removeTmp);

const PLAYWRIGHT = 'ptype\0browser\0--headless\0--remote-debugging-pipe\0--enable-unsafe-swiftshader';

function dump(crashpad: string, folder: string, id: string, text: string, at = new Date()): string {
	mkdirSync(join(crashpad, folder), { recursive: true });
	const path = join(crashpad, folder, `${id}.dmp`);
	writeFileSync(path, Buffer.concat([Buffer.from([0x4d, 0x44, 0x4d, 0x50, 0, 0xff]), Buffer.from(text)]));
	utimesSync(path, at, at);
	return path;
}

test('sweeps only the dumps a Playwright headless Chrome wrote since the run started', () => {
	const crashpad = tmpPath();
	const since = Date.now() - 1000;
	const ours = [dump(crashpad, 'completed', 'a', PLAYWRIGHT), dump(crashpad, 'pending', 'b', PLAYWRIGHT)];
	mkdirSync(join(crashpad, 'attachments', 'a'), { recursive: true });
	const kept = [
		dump(crashpad, 'completed', 'own-chrome', 'ptype\0browser\0--flag-switches-begin'),
		dump(crashpad, 'completed', 'before-run', PLAYWRIGHT, new Date(since - 60_000))
	];

	expect(sweepCrashDumps(since, [crashpad, tmpPath()])).toBe(2);
	expect(ours.filter((path) => existsSync(path))).toEqual([]);
	expect(existsSync(join(crashpad, 'attachments', 'a'))).toBe(false);
	expect(kept.filter((path) => existsSync(path))).toEqual(kept);
});

const crashpad = CRASHPAD.find((path) => existsSync(join(path, 'completed')));

test.skipIf(!launch.channel || !crashpad)('a headless Chrome run leaves no dump behind once swept', async () => {
	const completed = join(crashpad!, 'completed');
	const before = new Set(readdirSync(completed));
	const since = Date.now();
	const browser = await chromium.launch(launch);
	await browser.newPage();
	await browser.close();

	sweepCrashDumps(since);
	expect(readdirSync(completed).filter((name) => !before.has(name))).toEqual([]);
});
