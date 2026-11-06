/** mise run release, after mise run pack: publish the tarball pack checked to npm, only when its version is not there yet.
 * In CI, npm proves who publishes through the workflow's OIDC token (trusted publishing); nothing here ships. */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ROOT } from '../lib/server/paths';
import { NAME } from './package';

type Run = (cmd: string, args: string[]) => { code: number; stdout: string };

const run: Run = (cmd, args) => {
	try {
		return { code: 0, stdout: execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }) };
	} catch (e) {
		return { code: (e as { status?: number }).status ?? 1, stdout: '' };
	}
};

/** The tarball npm pack names for a version. */
export function tarballOf(out: string, version: string): string {
	return join(out, `${NAME.replace(/^@/, '').replace('/', '-')}-${version}.tgz`);
}

/** Publish version's tarball unless npm already has that version; returns what was done. */
export function release(version: string, out: string, exec: Run = run): 'published' | 'already published' {
	if (exec('npm', ['view', `${NAME}@${version}`, 'version', '--json']).stdout.trim()) return 'already published';
	const tarball = tarballOf(out, version);
	if (!existsSync(tarball)) throw new Error(`no ${basename(tarball)}: run mise run pack first`);
	const published = exec('npm', ['publish', tarball, '--access', 'public']);
	if (published.code) throw new Error(`npm publish ${basename(tarball)} failed`);
	return 'published';
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) {
	const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string };
	console.log(`${NAME}@${version}: ${release(version, join(ROOT, 'tmp', 'package'))}`);
}
