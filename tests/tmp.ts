/** Temporary folders for tests, each deleted by `removeTmp` once its test file is done. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const made: string[] = [];

export function tmpPath(prefix = 'coord-test-'): string {
	const path = mkdtempSync(join(tmpdir(), prefix));
	made.push(path);
	return path;
}

export function removeTmp(): void {
	for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true, maxRetries: 3 });
}
