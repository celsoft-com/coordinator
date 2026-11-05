/** Mockup answers for a slot's Secrets view: acme/api@api/review's worktree, its own .env.secrets. */
const values: Record<string, string> = { DATABASE_URL: 'postgres://api:review@localhost:5432/api_review', STRIPE_KEY: '' };
const keys = () => [
	{ name: 'DATABASE_URL', declared: true, state: values.DATABASE_URL ? 'filled' : 'empty' },
	{ name: 'STRIPE_KEY', declared: true, state: values.STRIPE_KEY ? 'filled' : 'empty' },
	{ name: 'SENTRY_DSN', declared: true, state: 'SENTRY_DSN' in values ? 'filled' : 'missing' }
];

export default async function answer(path: string, body: { slot?: string; changes?: Record<string, string> }): Promise<unknown> {
	if (path !== 'secrets' || !body.slot) return undefined;
	if (body.changes) return Object.assign(values, body.changes), { saved: Object.keys(body.changes) };
	return { values, secrets: { ignored: true, keys: keys() } };
}
