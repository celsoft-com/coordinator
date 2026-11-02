/** The repos agents start in: the clones at <development folder>/repos/<org>/<repo>, as the git-workflow skill lays them out and lists them. */

import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { cmp } from './model';
import { ROOT } from './paths';

const run = promisify(execFile);
const TASKS = join(ROOT, 'harness', 'skills', 'git-workflow', 'mise-tasks');
const CACHE_SECONDS = 30;

interface Result {
	code: number;
	stdout: string;
	stderr: string;
}

async function exec(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {}): Promise<Result> {
	try {
		const { stdout, stderr } = await run(cmd, args, { ...opts, maxBuffer: 16 * 1024 * 1024 });
		return { code: 0, stdout, stderr };
	} catch (e) {
		const err = e as { code?: number | string; stdout?: string; stderr?: string; message: string };
		return { code: typeof err.code === 'number' ? err.code : 1, stdout: err.stdout ?? '', stderr: err.stderr ?? err.message };
	}
}

export class Repos {
	private cache: { root: string; at: number; found: string[] } | null = null;

	/** Every clone as org/repo, from the skill's own repo-list task (a folder, or a worktree, is never one). */
	async list(developmentRoot: string): Promise<string[]> {
		if (this.cache && this.cache.root === developmentRoot && Date.now() - this.cache.at < CACHE_SECONDS * 1000) return this.cache.found;
		const proc = await exec('mise', ['run', '-q', join(TASKS, 'repo-list')], {
			cwd: '/',
			timeout: 30_000,
			env: { ...process.env, DEVELOPMENT_ROOT: developmentRoot }
		});
		const found = proc.stdout
			.split('\n')
			.map((l) => l.trim())
			.filter((l) => l && l.split('/').length === 2)
			.sort((a, b) => cmp(a.toLowerCase(), b.toLowerCase()));
		this.cache = { root: developmentRoot, at: Date.now(), found };
		return found;
	}

	forget(): void {
		this.cache = null;
	}

	/** The repo's main checkout, on its default branch. */
	static path(developmentRoot: string, repo: string): string {
		return join(developmentRoot, 'repos', repo);
	}

	/** Clone org/repo from GitHub to its place under repos, with the git-workflow skill's own clone task. */
	async clone(developmentRoot: string, repo: string): Promise<void> {
		const [org, name] = repo.split('/', 2);
		const proc = await exec('mise', ['run', '-q', join(TASKS, 'clone'), org, name], {
			cwd: '/',
			timeout: 600_000,
			env: { ...process.env, DEVELOPMENT_ROOT: developmentRoot }
		});
		this.cache = null;
		const git = join(Repos.path(developmentRoot, repo), '.git');
		if (proc.code || !(existsSync(git) && statSync(git).isDirectory()))
			throw new Error(`could not clone ${repo}: ${(proc.stderr || proc.stdout).trim().slice(-300)}`);
	}

	/** Delete the branch; one that does not exist is already deleted. */
	async deleteBranch(developmentRoot: string, repo: string, branch: string): Promise<void> {
		const root = Repos.path(developmentRoot, repo);
		if ((await exec('git', ['-C', root, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code) return;
		const proc = await exec('git', ['-C', root, 'branch', '-D', branch]);
		if (proc.code) throw new Error(`could not delete branch ${branch} of ${repo}: ${proc.stderr.trim()}`);
	}

	/** The worktree's uncommitted changes, one git status line each; none when it is gone. */
	static async changes(worktree: string): Promise<string[]> {
		if (!(existsSync(worktree) && statSync(worktree).isDirectory())) return [];
		const proc = await exec('git', ['-C', worktree, 'status', '--porcelain']);
		return proc.stdout.split('\n').filter((l) => l.trim());
	}

	/** The branch's commits on no remote, one line each: what deleting the branch would lose. */
	async unpushed(developmentRoot: string, repo: string, branch: string): Promise<string[]> {
		const proc = await exec('git', ['-C', Repos.path(developmentRoot, repo), 'log', '--oneline', branch, '--not', '--remotes']);
		return proc.code === 0 ? proc.stdout.split('\n').filter((l) => l.trim()) : [];
	}

	async hasCommits(developmentRoot: string, repo: string): Promise<boolean> {
		return (await exec('git', ['-C', Repos.path(developmentRoot, repo), 'rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
	}

	/** Where the repo's worktree for a branch lives, branch first, as the git-workflow skill lays them out. */
	static worktree(developmentRoot: string, branch: string, repo: string): string {
		return join(developmentRoot, 'worktrees', branch, repo);
	}

	/** The branch a worktree has checked out, or null when it is not a worktree. */
	static async branchAt(path: string): Promise<string | null> {
		const proc = await exec('git', ['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD']);
		return proc.code ? null : proc.stdout.trim();
	}
}

export { exec };
