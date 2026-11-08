/** The repos' git: clones at <development folder>/repos/<org>/<repo>, and what
 * git says of a checkout's branches and worktrees. Which repos there are is the bus's record (system/repos.ts). */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { StaleCheckout } from '../view';
import { cmp } from './model';

const run = promisify(execFile);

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

/** A local branch as git has it. Ahead and behind count against the default branch; unpushed counts commits on no remote. */
export interface Branch {
	name: string;
	sha: string;
	subject: string;
	date: string;
	upstream: string | null;
	ahead: number;
	behind: number;
	unpushed: number;
}

/** A worktree as `git worktree list` has it: the main checkout first. */
export interface Worktree {
	path: string;
	head: string;
	branch: string | null;
	date: string | null;
}

const SEP = '\x1f';

/** The first few of a list of files, and how many more. */
const listed = (files: string[], shown = 5) => files.slice(0, shown).join(', ') + (files.length > shown ? `, and ${files.length - shown} more` : '');

/** The repos' git: the one place that runs git on them. Every method but the import and a
 * clone takes the repo's checkout, wherever it is. */
export class Repos {
	/** Every clone under the development folder as org/repo, a folder at repos/<org>/<repo> with a .git folder (a plain
	 * folder, or a worktree whose .git is a file, is never one): only the one-time import asks. */
	async found(developmentRoot: string): Promise<string[]> {
		const repos = join(developmentRoot, 'repos');
		const dirs = (path: string) => (existsSync(path) ? readdirSync(path, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : []);
		return dirs(repos)
			.flatMap((org) => dirs(join(repos, org)).map((name) => `${org}/${name}`))
			.filter((repo) => Repos.isClone(join(repos, repo)))
			.sort((a, b) => cmp(a.toLowerCase(), b.toLowerCase()));
	}

	/** Where a repo is cloned to: its place under repos, as the git-workflow skill lays them out. */
	static path(developmentRoot: string, repo: string): string {
		return join(developmentRoot, 'repos', repo);
	}

	static isClone(path: string): boolean {
		const git = join(path, '.git');
		return existsSync(git) && statSync(git).isDirectory();
	}

	/** Clone org/repo from GitHub to its place under repos, over SSH, with the ssh command its org's login names when it
	 * has one. */
	async clone(developmentRoot: string, repo: string, sshCommand: string | null = null): Promise<string> {
		const path = Repos.path(developmentRoot, repo);
		if (Repos.isClone(path)) return path;
		if (existsSync(path)) throw new Error(`could not clone ${repo}: ${path} exists but is not a git clone`);
		mkdirSync(dirname(path), { recursive: true });
		const env = sshCommand ? { ...process.env, GIT_SSH_COMMAND: sshCommand } : undefined;
		const proc = await exec('git', ['clone', '--quiet', `git@github.com:${repo}.git`, path], { cwd: '/', timeout: 600_000, env });
		if (proc.code || !Repos.isClone(path)) throw new Error(`could not clone ${repo}: ${(proc.stderr || proc.stdout).trim().slice(-300)}`);
		return path;
	}

	/** The default branch: the remote's, as origin/HEAD records it, else the branch the checkout is on, else main. */
	/** Whether git ignores a path in the checkout, so a file there can never be committed. */
	async ignored(checkout: string, path: string): Promise<boolean> {
		return (await exec('git', ['-C', checkout, 'check-ignore', '--quiet', '--', path])).code === 0;
	}

	async defaultBranch(checkout: string): Promise<string> {
		const origin = await exec('git', ['-C', checkout, 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
		if (!origin.code && origin.stdout.trim()) return origin.stdout.trim().replace(/^origin\//, '');
		const current = await exec('git', ['-C', checkout, 'branch', '--show-current']);
		return current.stdout.trim() || 'main';
	}

	async remote(checkout: string): Promise<string | null> {
		const proc = await exec('git', ['-C', checkout, 'remote', 'get-url', 'origin']);
		return proc.code ? null : proc.stdout.trim() || null;
	}

	/** Every local branch's name. */
	async branchNames(checkout: string): Promise<string[]> {
		const proc = await exec('git', ['-C', checkout, 'for-each-ref', 'refs/heads', '--format=%(refname:short)']);
		return proc.stdout.split('\n').filter((l) => l.trim());
	}

	/** Every local branch, with its last commit, how it stands against the default branch, and its commits on no remote. */
	async branches(checkout: string, defaultBranch: string): Promise<Branch[]> {
		const base = (await exec('git', ['-C', checkout, 'rev-parse', '--verify', '--quiet', `refs/heads/${defaultBranch}`])).code ? null : defaultBranch;
		const fields = ['%(refname:short)', '%(objectname:short)', '%(subject)', '%(committerdate:iso-strict)', '%(upstream:short)'];
		if (base) fields.push(`%(ahead-behind:${base})`);
		const proc = await exec('git', ['-C', checkout, 'for-each-ref', 'refs/heads', `--format=${fields.join(SEP)}`]);
		const rows = proc.stdout.split('\n').filter((l) => l.trim());
		return Promise.all(
			rows.map(async (row) => {
				const [name, sha, subject, date, upstream, counts] = row.split(SEP);
				const [ahead, behind] = (counts ?? '0 0').split(' ').map(Number);
				const unpushed = await exec('git', ['-C', checkout, 'rev-list', '--count', `refs/heads/${name}`, '--not', '--remotes']);
				return { name, sha, subject, date, upstream: upstream || null, ahead, behind, unpushed: Number(unpushed.stdout.trim()) || 0 };
			})
		);
	}

	/** Every worktree of the repo, the main checkout first, each with its last commit's date. */
	async worktrees(checkout: string): Promise<Worktree[]> {
		const proc = await exec('git', ['-C', checkout, 'worktree', 'list', '--porcelain']);
		const found: Worktree[] = [];
		for (const block of proc.stdout.split('\n\n')) {
			const line = (key: string) => block.split('\n').find((l) => l.startsWith(key + ' '))?.slice(key.length + 1) ?? null;
			const path = line('worktree');
			if (!path || block.split('\n').includes('bare')) continue;
			const ref = line('branch');
			found.push({ path, head: (line('HEAD') ?? '').slice(0, 7), branch: ref ? ref.replace(/^refs\/heads\//, '') : null, date: null });
		}
		return Promise.all(
			found.map(async (w) => {
				const log = w.head ? await exec('git', ['-C', checkout, 'log', '-1', '--format=%cI', w.head]) : null;
				return { ...w, date: log && !log.code ? log.stdout.trim() || null : null };
			})
		);
	}

	/** Delete the branch; one that does not exist is already deleted. */
	async deleteBranch(checkout: string, repo: string, branch: string): Promise<void> {
		if ((await exec('git', ['-C', checkout, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])).code) return;
		const proc = await exec('git', ['-C', checkout, 'branch', '-D', branch]);
		if (proc.code) throw new Error(`could not delete branch ${branch} of ${repo}: ${proc.stderr.trim()}`);
	}

	/** The worktree's uncommitted changes, one git status line each; none when it is gone. */
	static async changes(worktree: string): Promise<string[]> {
		if (!(existsSync(worktree) && statSync(worktree).isDirectory())) return [];
		const proc = await exec('git', ['-C', worktree, 'status', '--porcelain']);
		return proc.stdout.split('\n').filter((l) => l.trim());
	}

	/** The branch's commits on no remote, one line each: what deleting the branch would lose. */
	async unpushed(checkout: string, branch: string): Promise<string[]> {
		const proc = await exec('git', ['-C', checkout, 'log', '--oneline', branch, '--not', '--remotes']);
		return proc.code === 0 ? proc.stdout.split('\n').filter((l) => l.trim()) : [];
	}

	/** The full hash of the commit a hash names in the checkout, or null when it names none. */
	async commit(checkout: string, hash: string): Promise<string | null> {
		const proc = await exec('git', ['-C', checkout, 'rev-parse', '--verify', '--quiet', `${hash}^{commit}`]);
		return proc.code ? null : proc.stdout.trim() || null;
	}

	async hasCommits(checkout: string): Promise<boolean> {
		return (await exec('git', ['-C', checkout, 'rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
	}

	// Landing: the git a Landing runs, from the slot's worktree so its hooks and config apply.

	/** Bring origin's refs up to date. */
	async fetch(cwd: string): Promise<Result> {
		return exec('git', ['-C', cwd, 'fetch', '--quiet', '--prune', 'origin'], { timeout: 120_000 });
	}

	/** The commit a ref names, or null when there is none. */
	async rev(cwd: string, ref: string): Promise<string | null> {
		const proc = await exec('git', ['-C', cwd, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
		return proc.code ? null : proc.stdout.trim() || null;
	}

	async isAncestor(cwd: string, ancestor: string, of: string): Promise<boolean> {
		return (await exec('git', ['-C', cwd, 'merge-base', '--is-ancestor', ancestor, of])).code === 0;
	}

	/** Every commit reachable from to and not from from, full hashes; null when either names no commit. */
	async commitSet(cwd: string, from: string, to: string): Promise<Set<string> | null> {
		const proc = await exec('git', ['-C', cwd, 'rev-list', `${from}..${to}`, '--'], { timeout: 60_000 });
		return proc.code ? null : new Set(proc.stdout.split('\n').filter(Boolean));
	}

	/** The commits in from that are not in base, oldest first, one line each. */
	async commitsBetween(cwd: string, base: string, from: string): Promise<string[]> {
		const proc = await exec('git', ['-C', cwd, 'log', '--reverse', '--format=%h %s', `${base}..${from}`]);
		return proc.code ? [] : proc.stdout.split('\n').filter((l) => l.trim());
	}

	/** The commit origin's branch is at, asking the remote itself, or null when it has no such branch. */
	async remoteBranch(cwd: string, branch: string): Promise<string | null> {
		const proc = await exec('git', ['-C', cwd, 'ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { timeout: 60_000 });
		return proc.code ? null : proc.stdout.split(/\s+/)[0] || null;
	}

	/** Push a commit to origin's branch: a fast-forward only, unless lease names the commit the branch must be at now
	 * (empty for a branch that must not exist), which allows a forced push over exactly that. Hooks run. */
	async push(cwd: string, commit: string, branch: string, lease?: string | null): Promise<Result> {
		const args = ['-C', cwd, 'push', '--porcelain'];
		if (lease !== undefined) args.push(`--force-with-lease=refs/heads/${branch}:${lease ?? ''}`);
		return exec('git', [...args, 'origin', `${commit}:refs/heads/${branch}`], { timeout: 600_000 });
	}

	/** Delete origin's branch while it is still at commit. */
	async deleteRemote(cwd: string, branch: string, commit: string): Promise<Result> {
		return exec('git', ['-C', cwd, 'push', '--porcelain', `--force-with-lease=refs/heads/${branch}:${commit}`, 'origin', `:refs/heads/${branch}`], {
			timeout: 120_000
		});
	}

	/** Fast-forward the local branch to commit, only where that disturbs nothing: in the worktree that has it checked out
	 * only when it has no tracked changes (git refuses an untracked file it would overwrite), else the bare ref when it is
	 * checked out nowhere. Null when it is at commit now, else what stopped it and how to clear it. */
	async fastForward(checkout: string, branch: string, commit: string): Promise<StaleCheckout | null> {
		const local = await this.rev(checkout, `refs/heads/${branch}`);
		const where = (await this.worktrees(checkout)).find((w) => w.branch === branch)?.path ?? null;
		const at = where ?? checkout;
		const stuck = async (why: string, fix: string): Promise<StaleCheckout> => ({ at, behind: local ? await this.count(checkout, local, commit) : 0, why, fix });
		if (local === commit) return null;
		if (local && !(await this.isAncestor(checkout, local, commit))) {
			const ahead = await this.count(checkout, commit, local);
			return stuck(`${branch} has ${ahead} commit${ahead === 1 ? '' : 's'} origin does not`, 'Push or drop them.');
		}
		if (!where)
			return (await exec('git', ['-C', checkout, 'update-ref', `refs/heads/${branch}`, commit])).code ? stuck('git could not move the branch', 'Run git pull --ff-only there.') : null;
		const changed = (await exec('git', ['-C', at, 'status', '--porcelain', '--untracked-files=no'])).stdout.split('\n').filter((l) => l.trim()).map((l) => l.slice(3));
		if (changed.length) return stuck(`it has uncommitted changes: ${listed(changed)}`, 'Commit, stash, or discard them.');
		const merged = await exec('git', ['-C', at, 'merge', '--quiet', '--ff-only', commit]);
		if (!merged.code) return null;
		const blocking = merged.stderr.split('\n').filter((l) => l.startsWith('\t')).map((l) => l.trim());
		return blocking.length
			? stuck(`untracked files would be overwritten: ${listed(blocking)}`, 'Delete or move them.')
			: stuck(`git refused: ${merged.stderr.trim().split('\n')[0]}`, 'Run git pull --ff-only there.');
	}

	private async count(cwd: string, from: string, to: string): Promise<number> {
		return Number((await exec('git', ['-C', cwd, 'rev-list', '--count', `${from}..${to}`])).stdout.trim()) || 0;
	}

	/** The folder that has branch checked out in this clone, or null when none has. */
	async checkedOut(checkout: string, branch: string): Promise<string | null> {
		return (await this.worktrees(checkout)).find((w) => w.branch === branch)?.path ?? null;
	}

	/** Where the repo's worktree for a branch lives, branch first, as the git-workflow skill lays them out. */
	static worktree(developmentRoot: string, branch: string, repo: string): string {
		return join(developmentRoot, 'worktrees', branch, repo);
	}

	/** A commit on parent changing only the files named, each path from the repo's root to its text, or null to remove it,
	 * made without a worktree, so no checkout is touched; signed by the repo's own user.name and user.email. Its hash. */
	async commitFiles(checkout: string, parent: string, files: Record<string, string | null>, message: string): Promise<string> {
		const scratch = mkdtempSync(join(tmpdir(), 'coord-commit-'));
		const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
		const git = async (...args: string[]) => {
			const proc = await exec('git', ['-C', checkout, ...args], { env });
			if (proc.code) throw new Error(`git ${args[0]} failed: ${(proc.stderr || proc.stdout).trim().slice(-300)}`);
			return proc.stdout.trim();
		};
		try {
			await git('read-tree', parent);
			for (const [path, text] of Object.entries(files)) {
				if (text === null) {
					await git('update-index', '--force-remove', '--', path);
					continue;
				}
				const blob = join(scratch, 'blob');
				writeFileSync(blob, text);
				const hash = await git('hash-object', '-w', '--', blob);
				await git('update-index', '--add', '--cacheinfo', `100644,${hash},${path}`);
			}
			const tree = await git('write-tree');
			return await git('commit-tree', tree, '-p', parent, '-m', message);
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	}

	/** The branch a worktree has checked out, or null when it is not a worktree. */
	static async branchAt(path: string): Promise<string | null> {
		const proc = await exec('git', ['-C', path, 'rev-parse', '--abbrev-ref', 'HEAD']);
		return proc.code ? null : proc.stdout.trim();
	}
}

export { exec, type Result };
