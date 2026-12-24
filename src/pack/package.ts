/** The package: a staging folder holding only what an installed coordinator runs, bundled so it installs no dependency,
 * checked as safe to share, then packed by npm. Run by mise run pack; nothing here ships. */

import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { build } from 'esbuild';
import satisfies from 'spdx-satisfies';
import { ROOT } from '../lib/server/paths';

export const NAME = '@celsoft/coordinator';
export const REPOSITORY = 'git+https://github.com/celsoft-com/coordinator.git';

/** Everything the package holds, by its top-level name; anything else in the staging folder fails the checks. */
export const SHIPPED = ['package.json', 'README.md', 'CHANGELOG.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'dist', 'build', 'agents', 'skills', 'client'];

/** Folders copied as they are, leaving out each one's tests. */
const COPIED = ['agents', 'skills', 'client'];

/** Licenses that let the bundled code be passed on, with its notice. */
export const ALLOWED_LICENSES = ['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense'];

/** What must never appear in a shipped file: the names of the person and places this coordinator was built by, and of a home
 * folder. Names that may not even be listed here are in PRIVATE_NAMES (privateNames). */
export const FORBIDDEN = [/celsoft(?!(-com)?\/coordinator)/i, /seanodell/i, /\/Users\/[A-Za-z]/, new RegExp(homedir().replace(/[/\\.]/g, '\\$&'))];

/** The names no public file may hold, this one included, so they are listed outside the repo: a pattern a line, any case, in
 * PRIVATE_NAMES, an Actions secret of the repo's. No list is an error, never a pass, and no error shows a pattern, since a
 * release's log is public. */
export function privateNames(list = process.env.PRIVATE_NAMES ?? ''): RegExp[] {
	const lines = list.split('\n').map((l) => l.trim());
	if (!lines.some(Boolean)) throw new Error('PRIVATE_NAMES is not set: the names the package must not hold, a pattern a line');
	return lines.flatMap((line, i) => {
		if (!line) return [];
		try {
			return [new RegExp(line, 'i')];
		} catch {
			throw new Error(`PRIVATE_NAMES line ${i + 1} is not a regular expression`);
		}
	});
}

const pkg = () => JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string; engines: Record<string, string> };

/** Bundle the command, the Port, and the built page, each with every package it uses inside it; returns the folder of every
 * package whose code the bundles carry, as esbuild's metafile and the page's source maps name them. */
export async function bundle(stage: string): Promise<string[]> {
	const common = { bundle: true, platform: 'node', format: 'esm', target: 'node22', legalComments: 'none', logLevel: 'warning' } as const;
	// Packages written for require need it in an ES module bundle.
	const banner = { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" };
	const server = await build({ ...common, metafile: true, entryPoints: { cli: join(ROOT, 'src', 'cli', 'main.ts'), port: join(ROOT, 'src', 'port', 'main.ts') }, outdir: join(stage, 'dist'), banner, external: ['vite'] });
	const page = join(ROOT, 'build');
	if (!existsSync(join(page, 'handler.js'))) throw new Error('the page is not built: run vite build first');
	const handler = await build({ ...common, metafile: true, entryPoints: { handler: join(page, 'handler.js') }, outdir: join(stage, 'build'), splitting: true, banner });
	cpSync(join(page, 'client'), join(stage, 'build', 'client'), { recursive: true, filter: (src) => !src.endsWith('.map') });
	const cli = join(stage, 'dist', 'cli.js');
	writeFileSync(cli, `#!/usr/bin/env node\n${readFileSync(cli, 'utf8')}`);
	chmodSync(cli, 0o755);
	const inputs = [...Object.keys(server.metafile.inputs), ...Object.keys(handler.metafile.inputs)].map((f) => resolve(process.cwd(), f));
	const mapped = readdirSync(page, { recursive: true })
		.map(String)
		.filter((f) => f.endsWith('.map'))
		.flatMap((f) => (JSON.parse(readFileSync(join(page, f), 'utf8')).sources as string[]).map((s) => resolve(dirname(join(page, f)), s)));
	return packagesOf([...inputs, ...mapped]);
}

/** The package folders the files are in: each one's last node_modules/<name>, with its scope. */
export function packagesOf(files: string[]): string[] {
	const dirs = new Set<string>();
	for (const file of files) {
		const at = file.lastIndexOf(`${sep}node_modules${sep}`);
		if (at < 0) continue;
		const [first, second] = file.slice(at + 14).split(sep);
		dirs.add(file.slice(0, at + 14) + (first.startsWith('@') ? `${first}${sep}${second}` : first));
	}
	return [...dirs].sort();
}

/** The staging folder, made fresh: the bundles, the shipped folders, the README and changelog, the notices, and a package.json of its own. */
export async function stage(out: string): Promise<string> {
	rmSync(out, { recursive: true, force: true });
	mkdirSync(out, { recursive: true });
	const carried = await bundle(out);
	for (const dir of COPIED) cpSync(join(ROOT, dir), join(out, dir), { recursive: true, filter: (src) => !/(^|\/)tests?(\/|$)|\.test\.|tsconfig\.json$|\.DS_Store$/.test(relative(ROOT, src)) });
	for (const doc of ['README.md', 'CHANGELOG.md', 'LICENSE']) cpSync(join(ROOT, doc), join(out, doc));
	writeFileSync(join(out, 'THIRD_PARTY_NOTICES.md'), notices(carried));
	const { version, engines } = pkg();
	const manifest = {
		name: NAME,
		version,
		description: 'A bus and a web page for Claude Code agents running in Herdr: start them, message them, and land their work.',
		type: 'module',
		bin: { coordinator: 'dist/cli.js' },
		engines,
		license: 'MIT',
		// npm trusts a publish from CI only when this names the repo it ran in.
		repository: { type: 'git', url: REPOSITORY },
		publishConfig: { access: 'public' }
	};
	writeFileSync(join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
	return out;
}

/** Whether a license, an SPDX expression such as `(MIT OR Apache-2.0)`, lets the package be passed on under one we allow. */
export function allowed(license: string): boolean {
	try {
		return satisfies(license, ALLOWED_LICENSES);
	} catch {
		return false;
	}
}

/** The notices of the packages in these folders, each its license and its license file; one whose license may not be passed on
 * fails the build. */
export function notices(dirs: string[]): string {
	const packages = dirs.map((dir) => {
		const meta = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name: string; version: string; license?: string };
		const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)(\.|$)/i.test(f));
		return { ...meta, license: meta.license ?? 'UNKNOWN', text: file ? readFileSync(join(dir, file), 'utf8').trim() : null };
	});
	const refused = packages.filter((p) => !allowed(p.license));
	if (refused.length) throw new Error(`licenses that may not be bundled: ${refused.map((p) => `${p.name} (${p.license})`).join(', ')}`);
	const seen = new Set<string>();
	const parts = packages
		.filter((p) => !seen.has(`${p.name}@${p.version}`) && seen.add(`${p.name}@${p.version}`))
		.sort((a, b) => a.name.localeCompare(b.name))
		.map((p) => `## ${p.name} ${p.version}\n\n${p.license}${p.text ? `\n\n\`\`\`\n${p.text}\n\`\`\`` : ''}`);
	return `# Third-party notices\n\nThe coordinator's bundles carry code from these packages, each under its own license.\n\n${parts.join('\n\n')}\n`;
}

export interface Problem {
	check: string;
	file: string;
	detail: string;
}

function files(dir: string): string[] {
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((d) => d.isFile())
		.map((d) => relative(dir, join(d.parentPath, d.name)));
}

/** Whether the staging folder is safe to share: only the shipped names, none of the forbidden or private names in any file the
 * user can read (the notices only name their packages' own authors), and no secret, as gitleaks finds them. A private name
 * found is never shown, only its file. */
export function check(stageDir: string, hidden = privateNames(), scan: (dir: string) => Problem[] = gitleaks): Problem[] {
	const problems: Problem[] = [];
	for (const top of readdirSync(stageDir)) if (!SHIPPED.includes(top)) problems.push({ check: 'files', file: top, detail: 'not one of the shipped files' });
	for (const file of files(stageDir)) {
		if (file.endsWith('.map')) problems.push({ check: 'files', file, detail: 'a source map' });
		if (file === 'THIRD_PARTY_NOTICES.md' || file.endsWith('.map')) continue;
		const text = readFileSync(join(stageDir, file), 'utf8');
		for (const word of FORBIDDEN) {
			const found = text.match(word);
			if (found) problems.push({ check: 'names', file, detail: `names ${found[0]}` });
		}
		if (hidden.some((name) => name.test(text))) problems.push({ check: 'names', file, detail: 'holds a private name' });
	}
	return [...problems, ...scan(stageDir)];
}

/** Secrets in the folder, as gitleaks finds them. */
export function gitleaks(dir: string): Problem[] {
	const report = join(dir, '..', `${basename(dir)}.gitleaks.json`);
	try {
		execFileSync('gitleaks', ['dir', dir, '--no-banner', '--exit-code', '0', '--report-format', 'json', '--report-path', report], { stdio: 'ignore' });
		const found = JSON.parse(readFileSync(report, 'utf8')) as { File: string; RuleID: string; StartLine: number }[];
		return found.map((f) => ({ check: 'secrets', file: relative(dir, f.File), detail: `${f.RuleID} at line ${f.StartLine}` }));
	} finally {
		rmSync(report, { force: true });
	}
}

/** Pack the staging folder with npm into out, returning the tarball and the files in it. */
export function pack(stageDir: string, out: string): { tarball: string; files: string[] } {
	mkdirSync(out, { recursive: true });
	const [result] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', out], { cwd: stageDir, encoding: 'utf8' })) as {
		filename: string;
		files: { path: string }[];
	}[];
	return { tarball: join(out, result.filename), files: result.files.map((f) => f.path).sort() };
}

/** mise run pack: stage, check, and pack, printing the tarball and every file in it, or each problem. */
async function main(): Promise<number> {
	const out = join(ROOT, 'tmp', 'package');
	const stageDir = await stage(join(out, 'stage'));
	const problems = check(stageDir);
	if (problems.length) {
		for (const p of problems) console.error(`${p.check}: ${p.file}: ${p.detail}`);
		return 1;
	}
	const { tarball, files: inside } = pack(stageDir, out);
	const size = statSync(tarball).size;
	console.log(`${tarball} (${Math.round(size / 1024)} KiB, ${inside.length} files)\n${inside.map((f) => `  ${f}`).join('\n')}`);
	return 0;
}

if (process.argv[1] && import.meta.url.endsWith(basename(process.argv[1]))) process.exit(await main());
