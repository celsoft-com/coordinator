/** Mockup answers for the Secrets category: acme/api's values, and the refusal acme/infra gets for an unignored file. */
const values: Record<string, Record<string, string>> = {
	'acme/api': { DATABASE_URL: 'postgres://api:example@db.internal:5432/api', STRIPE_KEY: 'sk_live_example', OLD_TOKEN: 'ghp_example' },
	'acme/infra': {}
};

export default async function answer(path: string, body: { repo: string; changes?: Record<string, string> }): Promise<unknown> {
	if (path !== 'secrets') return undefined;
	if (!body.changes) return { values: values[body.repo] ?? {} };
	if (body.repo === 'acme/infra') return { error: '.env.secrets is not gitignored in acme/infra. Add it to .gitignore, then save again.' };
	Object.assign((values[body.repo] ??= {}), body.changes);
	return { saved: Object.keys(body.changes) };
}
