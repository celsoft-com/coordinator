/** The plan for Change Summaries: the repo page's detail, with its landings, as the repos Message Type will answer it. */
const day = (n: number) => new Date(Date.now() - n * 86400_000).toISOString();

const changes = [
	{ id: 4, title: 'Retry failed webhook deliveries with backoff', summary: 'Failed webhook deliveries now retry five times with exponential backoff before they are marked dead.',
		built: 'A retry queue in the delivery worker: each failure is scheduled again at 1, 4, 16, 64, then 256 seconds.\nA dead letter table holds deliveries that never succeeded, shown on the admin page with a Resend button.',
		challenges: 'The first version slept in the worker, which blocked other deliveries; it moved to scheduled jobs.\nAfter rebasing onto the new job runner from #312, the retry schedule moved from a cron entry into the runner\'s delayed jobs, and the tests were rewritten for it.',
		slot: 'acme/api@webhook-retries', about: 'acme/api#webhook-retries', method: 'pr', link: 'https://github.com/acme/api/pull/318', pr: 318, commit: null, commits: 6, revised: true, at: day(0.2) },
	{ id: 3, title: 'Fix the login redirect after a session expires', summary: 'An expired session now returns the user to the page they were on after they log in again.',
		built: 'The login route keeps a signed `next` parameter and redirects to it after login, only to paths on this site.',
		challenges: 'Open redirects: the first version took any URL; it now refuses anything but a local path.',
		slot: 'acme/api@fix-login', about: 'acme/api#fix-login', method: 'pr', link: 'https://github.com/acme/api/pull/312', pr: 312, commit: null, commits: 3, revised: false, at: day(2) },
	{ id: 2, title: 'Add a health check endpoint', summary: 'GET /health answers with the database and queue status, for the load balancer.',
		built: 'A /health route that pings the database and the queue, answering 200 when both answer within a second and 503 otherwise.',
		challenges: '',
		slot: 'acme/api@health', about: null, method: 'push', link: 'https://github.com/acme/api/commit/9f2c1ab', pr: null, commit: '9f2c1ab4e0', commits: 1, revised: false, at: day(5) }
];

/** Older landings, so Show older has a page to load. */
const older = Array.from({ length: 6 }, (_, n) => ({
	id: -n, title: `Earlier change ${n + 1}`, summary: 'An older landing, loaded only when asked for.', built: 'Something built a while ago.', challenges: '',
	slot: 'acme/api@older', about: null, method: 'push', link: 'https://github.com/acme/api/commit/0000000', pr: null, commit: `000000${n}`, commits: 1, revised: false, at: day(10 + n)
}));

export default async function answer(path: string, body: { type?: string; body?: Record<string, unknown> }): Promise<unknown> {
	if (path === 'act' && body.type === 'changes')
		return String(body.body?.repo) !== 'acme/api' ? { changes: [], more: false } : body.body?.before ? { changes: older, more: false } : { changes, more: true };
	if (path !== 'act' || body.type !== 'repos' || !body.body?.repo) return undefined;
	const repo = String(body.body.repo);
	return {
		repo, path: `/dev/repos/${repo}`, default_branch: 'main', added: day(30), added_by: 'user', imported: true,
		settings: { landing: 'pr', pre_land: 'pnpm test', post_land: null, profile: 'default' }, secrets: { ignored: true, keys: [] },
		live: 1, slots: 3, open_issues: 1, checkout: null, remote: `git@github.com:${repo}.git`,
		issues: [{ issue: `${repo}#rate-limits`, title: 'Rate limit the public API', state: 'held', holder: `${repo}@rate-limits`, blocked: false }],
		branches: [{ name: 'main', sha: 'a1b2c3d', subject: 'Retry failed webhook deliveries with backoff (#318)', date: day(0.2), upstream: 'origin/main', ahead: 0, behind: 0, unpushed: 0, default: true, worktree: `/dev/repos/${repo}`, slot: null }],
		unknown_worktrees: []
	};
}
