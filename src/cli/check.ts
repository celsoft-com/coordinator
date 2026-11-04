/** check: whether this Mac has what a coordinator needs, each with how to get it, and whether a folder is in shape. */

import { execFileSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { Herdr, HerdrApi, Transport } from '../lib/server/herdr';
import type { Folder } from './folder';

export interface Finding {
	name: string;
	ok: boolean;
	/** Whether a coordinator cannot serve without it. */
	required: boolean;
	detail: string;
	fix?: string;
}

/** Minimum versions: Claude Code's launch flags (--setting-sources, --remote-control, --plugin-dir, --tools), git's
 * --path-format and worktrees, and gh's auth token --user for landing. */
export const MINIMUM = { node: '22.0.0', claude: '2.1.316', git: '2.31.0', gh: '2.40.0' };

export type Runner = (cmd: string, args: string[]) => string | null;

const run: Runner = (cmd, args) => {
	try {
		return execFileSync(cmd, args, { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'] });
	} catch {
		return null;
	}
};

export function atLeast(have: string, want: string): boolean {
	const a = have.split('.').map(Number);
	const b = want.split('.').map(Number);
	for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
	return true;
}

function tool(name: string, version: string | null, minimum: string, required: boolean, fix: string): Finding {
	if (!version) return { name, ok: false, required, detail: 'not found', fix };
	const ok = atLeast(version, minimum);
	return { name, ok, required, detail: ok ? version : `${version}, older than ${minimum}`, fix: ok ? undefined : fix };
}

const versionIn = (text: string | null) => text?.match(/(\d+\.\d+\.\d+)/)?.[1] ?? null;

export async function check(folder: Folder | null, options: { runner?: Runner; herdr?: () => Promise<unknown>; platform?: string } = {}): Promise<Finding[]> {
	const r = options.runner ?? run;
	const platform = options.platform ?? process.platform;
	const findings: Finding[] = [
		{ name: 'macOS', ok: platform === 'darwin', required: true, detail: platform, fix: 'The coordinator runs on macOS only; it reads memory and load from macOS.' },
		tool('Node', process.versions.node, MINIMUM.node, true, 'Install Node 22 or newer: https://nodejs.org'),
		tool('Claude Code', versionIn(r('claude', ['--version'])), MINIMUM.claude, true, 'Install or update Claude Code: https://claude.com/claude-code'),
		tool('git', versionIn(r('git', ['--version'])), MINIMUM.git, true, 'Install git, with the Xcode Command Line Tools or Homebrew.'),
		tool('gh', versionIn(r('gh', ['--version'])), MINIMUM.gh, false, 'Install the GitHub CLI and sign in (gh auth login): agents land their work through it.')
	];
	try {
		await (options.herdr ?? (() => new Herdr(new HerdrApi(new Transport())).panes()))();
		findings.push({ name: 'Herdr', ok: true, required: true, detail: 'running' });
	} catch (e) {
		findings.push({ name: 'Herdr', ok: false, required: true, detail: (e as Error).message, fix: 'Install Herdr and start it: agents run in its panes.' });
	}
	const tailscale = r('tailscale', ['version']);
	findings.push({ name: 'Tailscale', ok: true, required: false, detail: tailscale ? 'found: the page is served on your tailnet too' : 'not found: the page is served on this Mac only' });
	if (folder) findings.push(...folderFindings(folder));
	return findings;
}

function folderFindings(folder: Folder): Finding[] {
	const home = folder.home.path;
	if (!existsSync(home)) return [{ name: 'Folder', ok: false, required: true, detail: `no .coord in ${folder.root}`, fix: 'Make one with npx @seanodell/coordinator init <folder>.' }];
	const loose = (statSync(home).mode & 0o077) !== 0;
	return [{ name: 'Folder', ok: !loose, required: false, detail: loose ? `${home} is readable by others` : home, fix: loose ? 'Start the server: it makes .coord private.' : undefined }];
}

/** The findings as lines to print, and whether everything required is there. */
export function report(findings: Finding[]): { text: string; ok: boolean } {
	const lines = findings.map((f) => `${f.ok ? 'ok  ' : f.required ? 'MISS' : 'warn'} ${f.name}: ${f.detail}${f.fix ? `\n     ${f.fix}` : ''}`);
	return { text: lines.join('\n'), ok: findings.every((f) => f.ok || !f.required) };
}
