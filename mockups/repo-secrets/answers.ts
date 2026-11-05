/** Mockup answers for a repo's Secrets view: acme/api's main checkout, its .env.secrets. */
const values: Record<string, string> = { STRIPE_KEY: 'sk_live_example', SENTRY_DSN: '' };
const keys = () => [
	{ name: 'STRIPE_KEY', declared: true, state: values.STRIPE_KEY ? 'filled' : 'empty' },
	{ name: 'SENTRY_DSN', declared: true, state: values.SENTRY_DSN ? 'filled' : 'empty' },
	{ name: 'OPENROUTER_API_KEY', declared: true, state: 'OPENROUTER_API_KEY' in values ? 'filled' : 'missing' }
];

export default async function answer(path: string, body: { repo?: string; changes?: Record<string, string> }): Promise<unknown> {
	if (path !== 'secrets' || !body.repo) return undefined;
	if (body.changes) return Object.assign(values, body.changes), { saved: Object.keys(body.changes) };
	return { values, secrets: { ignored: true, keys: keys() } };
}
