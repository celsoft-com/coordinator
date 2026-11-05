import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTmp, tmpPath } from './tmp';

test('the temp folders tests make are deleted with what is in them', () => {
	const made = [tmpPath(), tmpPath('coord-')];
	writeFileSync(join(made[0], 'bus.json'), '{}');
	removeTmp();
	for (const path of made) expect(existsSync(path)).toBe(false);
});
