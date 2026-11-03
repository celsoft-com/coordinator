/** GitHub for Landings: every call names its account, mapped from the repo's org the way the github skill's gh-org does
 * (sharing its cache), and goes straight to GitHub's API with that account's token, never through gh's active account. */

import { join } from 'node:path';
import { exec } from './repos';
import { ROOT } from './paths';

const GH_ORG = join(ROOT, 'harness', 'skills', 'github', 'scripts', 'gh-org');
const API = 'https://api.github.com';
const TOKEN_MS = 10 * 60_000;

export class GitHubError extends Error {}

/** GitHub said to slow down: nothing more for this account until then. */
export class RateLimited extends GitHubError {
	constructor(readonly until: number) {
		super(`GitHub's rate limit for this account; waiting until ${new Date(until).toISOString()}`);
	}
}

export interface Note {
	id: string;
	author: string;
	kind: 'review' | 'comment';
	state: string | null;
	body: string;
	url: string;
}

export interface Check {
	name: string;
	state: string;
	url: string | null;
}

/** A PR as the watcher and agents' reads see it. */
export interface PrState {
	repo: string;
	number: number;
	url: string;
	state: 'OPEN' | 'MERGED' | 'CLOSED';
	updated_at: string;
	mergeable: string;
	/** The head commit's checks rolled up (SUCCESS, FAILURE, PENDING, ...), and each one, or null with none. */
	checks: string | null;
	check_runs: Check[];
	notes: Note[];
}

export interface Budget {
	remaining: number;
	limit: number;
	reset_at: string;
}

export interface OpenedPr {
	number: number;
	url: string;
	/** Whether auto-merge is on, or why not. */
	auto_merge: true | string;
	created: boolean;
}

/** What Landings ask of GitHub; a test stands in a fake. */
export interface GitHubApi {
	/** The account that acts for an org, or a GitHubError when none is mapped. */
	account(org: string): Promise<string>;
	/** Open a PR from head to base, or find the one already open from head to base, and turn on its auto-merge unless told not to. */
	openPr(account: string, repo: string, head: string, base: string, title: string, body: string, autoMerge?: boolean): Promise<OpenedPr>;
	/** Close a PR, when it is still open; its state before, as GitHub names it. */
	closePr(account: string, repo: string, number: number): Promise<PrState['state']>;
	/** Several PRs of one account's repos in one query, and what is left of its budget. */
	prs(account: string, which: { repo: string; number: number }[]): Promise<{ prs: PrState[]; budget: Budget }>;
}

const MERGE_ORDER = [
	['mergeCommitAllowed', 'MERGE'],
	['squashMergeAllowed', 'SQUASH'],
	['rebaseMergeAllowed', 'REBASE']
] as const;

const PR_FIELDS = `number url state updatedAt mergeable
	commits(last: 1) { nodes { commit { statusCheckRollup { state contexts(first: 50) { nodes {
		... on CheckRun { name conclusion status detailsUrl }
		... on StatusContext { context state targetUrl } } } } } } }
	reviews(last: 30) { nodes { id author { login } state body url } }
	comments(last: 30) { nodes { id author { login } body url } }`;

type Json = Record<string, any>;

function prOf(repo: string, pr: Json): PrState {
	const rollup = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup ?? null;
	const check_runs: Check[] = (rollup?.contexts?.nodes ?? []).map((c: Json) =>
		'context' in c ? { name: c.context, state: c.state, url: c.targetUrl ?? null } : { name: c.name, state: c.conclusion ?? c.status, url: c.detailsUrl ?? null }
	);
	const note = (kind: Note['kind']) => (n: Json): Note => ({
		id: n.id, author: n.author?.login ?? 'ghost', kind, state: n.state ?? null, body: n.body ?? '', url: n.url
	});
	return {
		repo, number: pr.number, url: pr.url, state: pr.state, updated_at: pr.updatedAt, mergeable: pr.mergeable,
		checks: rollup?.state ?? null, check_runs,
		notes: [...(pr.reviews?.nodes ?? []).map(note('review')), ...(pr.comments?.nodes ?? []).map(note('comment'))]
	};
}

export class GitHub implements GitHubApi {
	private tokens = new Map<string, { token: string; at: number }>();

	constructor(private readonly fetcher: typeof fetch = fetch) {}

	async account(org: string): Promise<string> {
		const proc = await exec(GH_ORG, ['account', org], { cwd: '/', timeout: 60_000 });
		const account = proc.stdout.trim().split('\n').pop()?.trim();
		if (proc.code || !account) throw new GitHubError(`no GitHub account is mapped to ${org}: ${proc.stderr.trim().split('\n').pop() ?? ''}`);
		return account;
	}

	/** The account's own token, checked to be that account's before it is used. */
	private async token(account: string): Promise<string> {
		const kept = this.tokens.get(account);
		if (kept && Date.now() - kept.at < TOKEN_MS) return kept.token;
		const proc = await exec('gh', ['auth', 'token', '--hostname', 'github.com', '--user', account], { cwd: '/', timeout: 30_000 });
		const token = proc.stdout.trim();
		if (proc.code || !token) throw new GitHubError(`no gh token for ${account}: run gh auth login as ${account}`);
		const login = (await this.graphql(token, 'query { viewer { login } }', {})).viewer.login as string;
		if (login.toLowerCase() !== account.toLowerCase()) throw new GitHubError(`the token for ${account} signs in as ${login}; nothing was sent`);
		this.tokens.set(account, { token, at: Date.now() });
		return token;
	}

	private async graphql(token: string, query: string, variables: Json): Promise<Json> {
		const res = await this.fetcher(`${API}/graphql`, {
			method: 'POST',
			headers: { Authorization: `bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'coordinator' },
			body: JSON.stringify({ query, variables })
		});
		if (res.status === 403 || res.status === 429) {
			const retry = Number(res.headers.get('retry-after'));
			const reset = Number(res.headers.get('x-ratelimit-reset'));
			throw new RateLimited(retry ? Date.now() + retry * 1000 : reset ? reset * 1000 : Date.now() + 15 * 60_000);
		}
		const out = (await res.json()) as Json;
		if (!res.ok || out.errors?.length) {
			const message = out.errors?.map((e: Json) => e.message).join('; ') || `HTTP ${res.status}`;
			if (out.errors?.some((e: Json) => e.type === 'RATE_LIMITED')) throw new RateLimited(Date.now() + 15 * 60_000);
			throw new GitHubError(message);
		}
		return out.data;
	}

	async openPr(account: string, repo: string, head: string, base: string, title: string, body: string, autoMerge = true): Promise<OpenedPr> {
		const token = await this.token(account);
		const [owner, name] = repo.split('/');
		const found = await this.graphql(
			token,
			`query($owner: String!, $name: String!, $head: String!, $base: String!) { repository(owner: $owner, name: $name) {
				id autoMergeAllowed mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed
				pullRequests(headRefName: $head, baseRefName: $base, states: OPEN, first: 1) { nodes { id number url autoMergeRequest { enabledAt } } } } }`,
			{ owner, name, head, base }
		);
		const r = found.repository;
		let pr = r.pullRequests.nodes[0] as Json | undefined;
		const created = !pr;
		if (!pr)
			pr = (
				await this.graphql(
					token,
					`mutation($input: CreatePullRequestInput!) { createPullRequest(input: $input) { pullRequest { id number url } } }`,
					{ input: { repositoryId: r.id, baseRefName: base, headRefName: head, title, body } }
				)
			).createPullRequest.pullRequest as Json;
		let auto_merge: true | string = true;
		if (!autoMerge) auto_merge = 'not asked for';
		else if (!pr.autoMergeRequest) {
			const method = MERGE_ORDER.find(([allowed]) => r[allowed])?.[1];
			if (!r.autoMergeAllowed) auto_merge = `${repo} does not allow auto-merge`;
			else if (!method) auto_merge = `${repo} allows no merge method`;
			else
				try {
					await this.graphql(
						token,
						`mutation($id: ID!, $method: PullRequestMergeMethod!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method }) { clientMutationId } }`,
						{ id: pr.id, method }
					);
				} catch (e) {
					if (e instanceof RateLimited) throw e;
					auto_merge = (e as Error).message;
				}
		}
		return { number: pr.number, url: pr.url, auto_merge, created };
	}

	async closePr(account: string, repo: string, number: number): Promise<PrState['state']> {
		const token = await this.token(account);
		const [owner, name] = repo.split('/');
		const pr = (
			await this.graphql(token, `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { id state } } }`, {
				owner, name, number
			})
		).repository.pullRequest as Json | null;
		if (!pr) throw new GitHubError(`${repo}#${number} is not a PR`);
		if (pr.state === 'OPEN')
			await this.graphql(token, `mutation($id: ID!) { closePullRequest(input: { pullRequestId: $id }) { clientMutationId } }`, { id: pr.id });
		return pr.state;
	}

	async prs(account: string, which: { repo: string; number: number }[]): Promise<{ prs: PrState[]; budget: Budget }> {
		const token = await this.token(account);
		const vars: Json = {};
		const decl: string[] = [];
		const parts = which.map((w, i) => {
			const [owner, name] = w.repo.split('/');
			Object.assign(vars, { [`o${i}`]: owner, [`n${i}`]: name, [`k${i}`]: w.number });
			decl.push(`$o${i}: String!`, `$n${i}: String!`, `$k${i}: Int!`);
			return `p${i}: repository(owner: $o${i}, name: $n${i}) { pullRequest(number: $k${i}) { ${PR_FIELDS} } }`;
		});
		const data = await this.graphql(token, `query(${decl.join(', ')}) { ${parts.join('\n')} rateLimit { remaining limit resetAt } }`, vars);
		const prs = which.flatMap((w, i) => (data[`p${i}`]?.pullRequest ? [prOf(w.repo, data[`p${i}`].pullRequest)] : []));
		return { prs, budget: { remaining: data.rateLimit.remaining, limit: data.rateLimit.limit, reset_at: data.rateLimit.resetAt } };
	}
}
