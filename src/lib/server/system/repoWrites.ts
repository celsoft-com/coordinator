/** Repo writes: files the page saves into a kept Repo, such as a Profile's folder. Where the Repo's git ignores them they are
 * written into its checkout at once; otherwise the server commits them onto origin's default branch, touching no checkout, and
 * lands that commit the Repo's way: pushed to the default branch, or opened as a PR with auto-merge on, watched until it merges. */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Bus } from '../bus';
import type { GitHubApi } from '../github';
import { get } from '../log';
import { Refused } from '../model';
import type { Repos } from '../repos';
import type { Checkouts } from './checkouts';

const LOG = get('repo-writes');
export const WATCH_MS = 2 * 60_000;

/** How a write ended: saved in the checkout, landed on the default branch, opened as a PR, or what a server that pushes nothing would have done. */
export type Written = { state: 'saved' } | { state: 'landed'; link: string } | { state: 'pr_open'; link: string; number: number } | { state: 'dry_run'; text: string };

/** A write opened as a PR, until it merges or closes. */
export interface PendingWrite {
	repo: string;
	/** What it changes, such as profile:standard, so the page shows it on that thing. */
	key: string;
	number: number;
	link: string;
	account: string;
}

export class RepoWrites {
	/** Told once a Repo's checkout holds a write: saved at once, or landed and fast-forwarded. */
	changed: (repo: string) => void = () => {};
	/** The account the bus acts as on GitHub for an org, wired by System. */
	accountFor: (org: string) => string = (org) => {
		throw new Refused(`${org} has no GitHub login`);
	};
	private pending = new Map<string, PendingWrite>();
	private queues = new Map<string, Promise<unknown>>();

	constructor(
		readonly bus: Bus,
		readonly git: Repos,
		readonly github: GitHubApi,
		readonly checkouts: Checkouts,
		/** Whether this server may push and open PRs; a Sandbox or test server only says what it would have sent. */
		readonly pushes: boolean
	) {}

	/** The write open as a PR for a key, if any. */
	pendingFor(key: string): PendingWrite | null {
		return this.pending.get(key) ?? null;
	}

	/** Write files into a Repo, each path from its root to its text, or null to remove it; one Repo's writes run one after another. */
	save(name: string, files: Record<string, string | null>, title: string, key: string): Promise<Written> {
		const next = (this.queues.get(name) ?? Promise.resolve()).then(() => this.write(name, files, title, key));
		this.queues.set(name, next.catch(() => {}));
		return next;
	}

	/** Whether a write to a path in the Repo is saved at once, since its git ignores it. */
	async atOnce(name: string, path: string): Promise<boolean> {
		const repo = this.bus.repo(name);
		return !!repo && (await this.git.ignored(repo.path, path));
	}

	private async write(name: string, files: Record<string, string | null>, title: string, key: string): Promise<Written> {
		const repo = this.bus.repo(name);
		if (!repo) throw new Refused(`no kept repo ${name}`);
		const paths = Object.keys(files);
		if (!paths.length) return { state: 'saved' };
		if (await this.git.ignored(repo.path, paths[0])) {
			for (const [path, text] of Object.entries(files)) {
				const at = join(repo.path, path);
				if (text === null) rmSync(at, { force: true });
				else {
					mkdirSync(dirname(at), { recursive: true });
					writeFileSync(at, text);
				}
			}
			this.changed(name);
			return { state: 'saved' };
		}
		if (this.pending.has(key)) throw new Refused(`your last change is still in its PR ${this.pending.get(key)!.link}; save again once it merges`);
		const method = repo.settings.landing;
		if (!method) throw new Refused(`you have not chosen how ${name} lands; set its Landing Method in its settings, then save again`);
		const base = repo.default_branch;
		const fetched = await this.git.fetch(repo.path);
		if (fetched.code) throw new Refused(`could not fetch ${name}: ${fetched.stderr.trim().slice(-300)}`);
		const parent = await this.git.rev(repo.path, `refs/remotes/origin/${base}`);
		if (!parent) throw new Refused(`origin has no ${base} in ${name}`);
		const commit = await this.git.commitFiles(repo.path, parent, files, title);
		if (!this.pushes) return { state: 'dry_run', text: `this server pushes nothing (a Sandbox or test); it would ${method === 'push' ? `push ${commit.slice(0, 7)} to ${base}` : 'open a PR'} in ${name}` };
		if (method === 'push') {
			const pushed = await this.git.push(repo.path, commit, base);
			if (pushed.code) throw new Refused(`the push to ${name} was refused, maybe because ${base} moved; save again:\n${(pushed.stderr || pushed.stdout).trim().slice(-300)}`);
			await this.checkouts.sync(name, commit);
			this.changed(name);
			return { state: 'landed', link: `https://github.com/${name}/commit/${commit}` };
		}
		const account = this.accountFor(name.split('/')[0]);
		const branch = `coord/${key.replace(/[^a-z0-9-]+/g, '-')}-${commit.slice(0, 7)}`;
		const pushed = await this.git.push(repo.path, commit, branch, '');
		if (pushed.code) throw new Refused(`the push of ${branch} to ${name} was refused:\n${(pushed.stderr || pushed.stdout).trim().slice(-300)}`);
		const pr = await this.github.openPr(account, name, branch, base, title, `${title}, saved from the coordinator's page.`, true);
		this.pending.set(key, { repo: name, key, number: pr.number, link: pr.url, account });
		return { state: 'pr_open', link: pr.url, number: pr.number };
	}

	/** Look at each open write's PR: once merged, fetch and fast-forward its Repo's checkout; once closed, forget it. */
	async watch(): Promise<void> {
		const byAccount = new Map<string, PendingWrite[]>();
		for (const p of this.pending.values()) byAccount.set(p.account, [...(byAccount.get(p.account) ?? []), p]);
		for (const [account, which] of byAccount) {
			const { prs } = await this.github.prs(account, which.map((p) => ({ repo: p.repo, number: p.number })));
			for (const pr of prs) {
				const p = which.find((x) => x.repo === pr.repo && x.number === pr.number);
				if (!p || pr.state === 'OPEN') continue;
				this.pending.delete(p.key);
				if (pr.state !== 'MERGED') continue;
				const repo = this.bus.repo(p.repo);
				if (!repo) continue;
				await this.git.fetch(repo.path);
				await this.checkouts.sync(p.repo);
				this.changed(p.repo);
			}
		}
	}

	async run(stop: () => boolean): Promise<void> {
		while (!stop()) {
			await new Promise((r) => setTimeout(r, WATCH_MS));
			if (this.pending.size) await this.watch().catch((e) => LOG.exception(e, 'watching saved changes failed'));
		}
	}
}
