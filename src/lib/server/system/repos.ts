/** The repos the bus keeps: imported once from the development folder, then added and forgotten only on request, and
 * each one's branches and worktrees from git, joined to the slots, agents, and issues the bus knows. */

import type { Logins } from './logins';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { Bus } from '../bus';
import { addressOfIssue, cmp, isLive, type IssueState, issueOrder, now, parseSlot, Refused, USER, slotName, slotOf, type Repo, unclosed, waitingOn } from '../model';
import { Repos, type Branch, type Worktree } from '../repos';
import { REPO_RULE, repoFrom } from '../../schemas/repo';
import type { RepoSettingsChange } from '../../schemas/repoSettings';
import type { StaleCheckout } from '../../view';
import type { Config } from './config';
import type { Changes } from '../changes';
import type { HerdrService } from '../herdr';
import { moveTranscripts } from '../transcripts';
import * as secrets from '../secrets';
import type { SecretsTarget, SecretsView } from '../../schemas/secrets';

/** How long a repo's git reads are kept before they are read again. */
const FRESH_MS = 5000;

export interface RepoSummary extends Repo {
	/** Its checkout's secrets as names and states, never a value. */
	secrets: SecretsView;
	live: number;
	slots: number;
	open_issues: number;
	checkout: StaleCheckout | null;
}

export interface BranchView extends Branch {
	default: boolean;
	worktree: string | null;
	slot: { slot: string; session: string; live: boolean; state: string; stage: string; holds: string[] } | null;
}

export interface RepoDetail extends RepoSummary {
	remote: string | null;
	branches: BranchView[];
	/** Worktrees outside the layout, listed only: the bus never adopts them. */
	unknown_worktrees: Worktree[];
	issues: { issue: string; title: string; state: IssueState; holder: string | null; blocked: boolean }[];
}

/** What a rename moved: the repo's new name, how many worktrees and agents' conversation folders moved, and whether origin
 * was pointed at the new name. */
export interface RepoRenamed {
	renamed: string;
	worktrees: number;
	conversations: number;
	origin: boolean;
}

interface GitRead {
	at: number;
	remote: string | null;
	branches: Branch[];
	worktrees: Worktree[];
}

const real = (path: string) => (existsSync(path) ? realpathSync(path) : path);

export class RepoRegistry {
	private importing: Promise<void> | null = null;
	private reads = new Map<string, GitRead>();
	private ignores = new Map<string, { at: number; ignored: boolean }>();
	/** What keeps a repo's checkout behind origin, from the Landings' Checkouts. */
	stale: (repo: string) => StaleCheckout | null = () => null;
	/** The GitHub logins, whose key a clone uses and whose identity a kept repo's config gets. */
	logins: Logins | null = null;

	constructor(
		readonly bus: Bus,
		readonly config: Config,
		readonly git = new Repos()
	) {}

	/** Every repo kept, by name; the first ask on a bus that never imported imports the development folder's clones. */
	async list(): Promise<Repo[]> {
		if (!this.bus.repos()) await (this.importing ??= this.importFolder().finally(() => (this.importing = null)));
		return (this.bus.repos() ?? []).sort((a, b) => cmp(a.repo.toLowerCase(), b.repo.toLowerCase()));
	}

	async names(): Promise<string[]> {
		return (await this.list()).map((r) => r.repo);
	}

	/** The kept repo named exactly so, or a refusal naming the one it differs from only by case, else the repos kept. */
	async known(name: string): Promise<Repo> {
		const list = await this.list();
		const repo = list.find((r) => r.repo === name);
		if (repo) return repo;
		const other = list.find((r) => r.repo.toLowerCase() === name.toLowerCase());
		if (other) throw new Refused(`no repo ${name}; it is spelled ${other.repo}`);
		throw new Refused(`no repo ${name}; the bus keeps ${list.map((r) => r.repo).join(', ') || 'none'}, and repo_add adds one`);
	}

	/** The repo's main checkout: its record's, or its place under repos for a repo no longer kept. */
	checkout(repo: string): string {
		return this.bus.repo(repo)?.path ?? Repos.path(this.config.developmentPath(), repo);
	}

	/** Clone the repo again when its checkout is gone, to its place under repos, and keep that as its checkout. */
	async restore(name: string): Promise<void> {
		if (Repos.isClone(this.checkout(name))) return;
		const path = await this.git.clone(this.config.developmentPath(), name, this.logins?.sshCommand(name) ?? null);
		const kept = this.bus.repo(name);
		if (kept && kept.path !== path) this.bus.putRepo({ ...kept, path });
		if (kept) await this.logins?.apply({ ...kept, path });
	}

	/** Record a repo named by org/repo or a GitHub URL: the clone already at its place under repos, or one cloned there. */
	async add(sender: string, input: string): Promise<{ repo: Repo; added: boolean; cloned: boolean }> {
		const name = repoFrom(input);
		if (!name) throw new Refused(`'${input}': ${REPO_RULE}`);
		const kept = (await this.list()).find((r) => r.repo.toLowerCase() === name.toLowerCase());
		if (kept) return { repo: kept, added: false, cloned: false };
		const development = this.config.developmentPath();
		let path = Repos.path(development, name);
		const cloned = !Repos.isClone(path);
		if (cloned) {
			try {
				path = await this.git.clone(development, name, this.logins?.sshCommand(name) ?? null);
			} catch (e) {
				throw new Refused((e as Error).message);
			}
		}
		const repo = this.bus.putRepo({ repo: name, path, default_branch: await this.git.defaultBranch(path), added: now(), added_by: sender, imported: false });
		await this.logins?.apply(repo);
		return { repo, added: true, cloned };
	}

	/** Stop keeping a repo; its files stay. Refused while it has an agent running or open or held issues, which would name a repo the bus no longer keeps. */
	/** The user changes some of a repo's settings, each already checked by its Field Schema. A setting that needs the bus or
	 * git to check it gets its Context Check here. */
	async setSettings(sender: string, name: string, change: RepoSettingsChange): Promise<Repo> {
		if (sender !== USER) throw new Refused("only user changes a repo's settings");
		await this.list();
		const repo = this.bus.repo(name);
		if (!repo) throw new Refused(`no repo ${name}`);
		return this.bus.putRepo({ ...repo, settings: { ...repo.settings, ...change } });
	}

	async forget(sender: string, name: string): Promise<Repo> {
		if (sender !== USER) throw new Refused('only user forgets a repo');
		const repo = await this.known(name);
		const live = this.bus.sessions().filter((s) => s.repo === name && isLive(s)).map(slotOf);
		if (live.length) throw new Refused(`${name} has agents running at ${live.join(', ')}; stop them first`);
		const open = this.bus.issues().filter((i) => i.repo === name && unclosed(i)).map(addressOfIssue);
		if (open.length) throw new Refused(`${name} has open or held issues: ${open.join(', ')}; close them first`);
		this.bus.forgetRepo(name);
		this.reads.delete(name);
		this.ignores.delete(repo.path);
		return repo;
	}

	/** The user renames a repo moved to another org or renamed on GitHub. Disk first: each worktree at its layout place moves
	 * to the new name's (its Herdr workspace closed, its agents' conversations moved with it), then origin, then every record
	 * in one change. A worktree that fails to move undoes those moved before it, so a refusal changes nothing. */
	async rename(sender: string, from: string, input: string, herdr: HerdrService, changes: Changes): Promise<RepoRenamed> {
		if (sender !== USER) throw new Refused('only user renames a repo');
		const repo = await this.known(from);
		const to = repoFrom(input);
		if (!to || to !== input.trim()) throw new Refused(`'${input}': ${REPO_RULE}`);
		const other = (await this.list()).find((r) => r.repo !== from && r.repo.toLowerCase() === to.toLowerCase());
		if (other || to === from) throw new Refused(other ? `${other.repo} is already kept` : `${from} already has that name`);
		const live = this.bus.sessions().filter((s) => s.repo === from && isLive(s)).map(slotOf);
		if (live.length) throw new Refused(`${from} has agents running at ${live.join(', ')}; stop them first`);
		const org = (name: string) => name.split('/')[0];
		if (this.logins?.loginFor(org(from)) && !this.logins.loginFor(org(to)))
			throw new Refused(`the bus keeps no GitHub login for ${org(to)}; add one, or point ${org(to)} at one, first`);
		const development = this.config.developmentPath();
		const moves = (await this.git.worktrees(repo.path))
			.filter((w) => w.branch && real(w.path) === real(Repos.worktree(development, w.branch, from)))
			.map((w) => ({ branch: w.branch!, from: w.path, to: Repos.worktree(development, w.branch!, to), named: [w.path, real(w.path), Repos.worktree(development, w.branch!, from)] }));
		const taken = moves.filter((m) => existsSync(m.to)).map((m) => m.to);
		if (taken.length) throw new Refused(`worktrees are already at ${taken.join(', ')}`);
		const done: typeof moves = [];
		try {
			for (const m of moves) {
				await herdr.closeWorktree(repo.path, m.branch);
				await this.git.moveWorktree(repo.path, m.from, m.to);
				done.push(m);
			}
		} catch (e) {
			for (const m of done.reverse()) await this.git.moveWorktree(repo.path, m.to, m.from).catch(() => undefined);
			throw new Refused(`nothing renamed: ${(e as Error).message}`);
		}
		const conversations = done.filter((m) => [...new Set(m.named)].some((path) => moveTranscripts(path, m.to))).length;
		const origin = await this.git.renameOrigin(repo.path, from, to);
		const moved = new Map(done.flatMap((m) => m.named.map((path) => [path, m.to] as const)));
		const renamed = this.bus.renameRepo(from, to, moved);
		changes.rename(from, to);
		this.reads.delete(from);
		await this.logins?.apply(renamed);
		return { renamed: to, worktrees: done.length, conversations, origin };
	}

	/** Every repo with what the bus knows of it: agents running, slots, and open or held issues. */
	async summaries(): Promise<RepoSummary[]> {
		return Promise.all((await this.list()).map((r) => this.summary(r)));
	}

	/** A repo's record, its branches and worktrees from git, each branch joined to the slot on it. Fresh reads git now and
	 * the default branch again. */
	async detail(name: string, fresh = false): Promise<RepoDetail> {
		let repo = await this.known(name);
		if (fresh) {
			const default_branch = await this.git.defaultBranch(repo.path);
			if (default_branch !== repo.default_branch) repo = this.bus.putRepo({ ...repo, default_branch });
		}
		const read = await this.read(repo, fresh);
		const development = this.config.developmentPath();
		const main = real(repo.path);
		const placeOf = (branch: string) => real(Repos.worktree(development, branch, name));
		const known = (w: Worktree) => real(w.path) === main || (w.branch !== null && real(w.path) === placeOf(w.branch));
		const branches = read.branches.map((b) => this.branchView(repo!, b, read.worktrees.find((w) => w.branch === b.name && known(w)) ?? null, main));
		branches.sort((a, b) => Number(b.default) - Number(a.default) || cmp(b.date, a.date));
		return {
			...(await this.summary(repo)),
			remote: read.remote,
			branches,
			unknown_worktrees: read.worktrees.filter((w) => !known(w)),
			issues: this.bus.issues().filter((i) => i.repo === name && unclosed(i))
				.sort(issueOrder).map((i) => ({
					issue: addressOfIssue(i), title: i.title, state: i.state, holder: i.holder, blocked: waitingOn(i, (a) => this.bus.issue(a)).length > 0
				}))
		};
	}

	/** The checkout whose .env.secrets a request names: a repo's main checkout, or a slot's worktree, which must be there. */
	async secretsCheckout(target: SecretsTarget): Promise<string> {
		if ('repo' in target) return (await this.known(target.repo)).path;
		const [name, track] = parseSlot(target.slot);
		await this.known(name);
		if (!this.bus.latestAt(target.slot)) throw new Refused(`the bus knows no slot ${target.slot}`);
		const path = Repos.worktree(this.config.developmentPath(), track, name);
		if (!existsSync(path)) throw new Refused(`${target.slot} has no worktree at ${path}`);
		return path;
	}

	/** A checkout's secrets' names and states, for a slot's Secrets view, which is not in the polled state. */
	async secretsView(target: SecretsTarget): Promise<SecretsView> {
		const path = await this.secretsCheckout(target);
		return secrets.view(path, await this.ignored(path));
	}

	/** A checkout's secrets' values, for the user's open Secrets view only. */
	async secretValues(target: SecretsTarget): Promise<Record<string, string>> {
		return secrets.values(await this.secretsCheckout(target));
	}

	/** Set some of a checkout's secrets, refused unless its .env.secrets is gitignored, checked now. */
	async saveSecrets(target: SecretsTarget, changes: Record<string, string>): Promise<void> {
		const path = await this.secretsCheckout(target);
		secrets.save(path, await this.ignoredNow(path), changes);
	}

	/** Add an empty secret name to a repo's or a slot's .env.secrets, refused unless it is gitignored, checked now. */
	async addSecret(target: SecretsTarget, key: string): Promise<'added' | 'already there'> {
		const path = await this.secretsCheckout(target);
		return secrets.addEmpty(path, await this.ignoredNow(path), key);
	}

	/** Give a slot's worktree a copy of its repo's .env.secrets, when it has none and git ignores the file there. */
	async seedSecrets(repo: string, worktree: string): Promise<boolean> {
		if (existsSync(join(worktree, secrets.SECRETS_FILE))) return false;
		return secrets.seed((await this.known(repo)).path, worktree, await this.ignoredNow(worktree));
	}

	private async ignoredNow(path: string): Promise<boolean> {
		const ignored = await this.git.ignored(path, secrets.SECRETS_FILE);
		this.ignores.set(path, { at: Date.now(), ignored });
		return ignored;
	}

	/** Whether the file is ignored is git's answer, kept as long as a git read, since the page asks every few seconds. */
	private async ignored(path: string): Promise<boolean> {
		const kept = this.ignores.get(path);
		return kept && Date.now() - kept.at < FRESH_MS ? kept.ignored : this.ignoredNow(path);
	}

	private async summary(repo: Repo): Promise<RepoSummary> {
		const slots = new Set(this.bus.sessions().filter((s) => s.repo === repo.repo).map(slotOf));
		return {
			...repo,
			secrets: secrets.view(repo.path, existsSync(repo.path) && (await this.ignored(repo.path))),
			live: this.bus.sessions().filter((s) => s.repo === repo.repo && isLive(s)).length,
			slots: slots.size,
			open_issues: this.bus.issues().filter((i) => i.repo === repo.repo && unclosed(i)).length,
			checkout: this.stale(repo.repo)
		};
	}

	private branchView(repo: Repo, b: Branch, worktree: Worktree | null, main: string): BranchView {
		const slot = slotName(repo.repo, b.name);
		const latest = this.bus.latestAt(slot);
		return {
			...b,
			default: b.name === repo.default_branch,
			worktree: worktree && (real(worktree.path) === main ? repo.path : worktree.path),
			slot: latest && {
				slot, session: latest.id, live: isLive(latest), state: latest.state, stage: latest.stage,
				holds: this.bus.issues().filter((i) => i.holder === slot && unclosed(i)).map(addressOfIssue)
			}
		};
	}

	private async read(repo: Repo, fresh: boolean): Promise<GitRead> {
		const kept = this.reads.get(repo.repo);
		if (kept && !fresh && Date.now() - kept.at < FRESH_MS) return kept;
		const [remote, branches, worktrees] = await Promise.all([
			this.git.remote(repo.path), this.git.branches(repo.path, repo.default_branch), this.git.worktrees(repo.path)
		]);
		const read = { at: Date.now(), remote, branches, worktrees };
		this.reads.set(repo.repo, read);
		return read;
	}

	private async importFolder(): Promise<void> {
		const development = this.config.developmentPath();
		const found = await this.git.found(development);
		const at = now();
		const repos = await Promise.all(
			found.map(async (repo) => {
				const path = Repos.path(development, repo);
				return { repo, path, default_branch: await this.git.defaultBranch(path), added: at, added_by: USER, imported: true };
			})
		);
		this.bus.importRepos(repos);
	}
}
