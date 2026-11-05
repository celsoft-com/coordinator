import type { RequestHandler } from '@sveltejs/kit';
import { SecretsRequest } from '#lib/schemas/secrets.ts';
import { answer, parsed } from '#lib/server/web/answer.ts';

/** Sean's open Secrets category: a repo's values read from its checkout's .env.secrets, or some of them saved there. Nothing
 * goes on the bus, and a refusal names fields, never a value. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { repos } = event.locals.served.system;
		const { repo, changes } = await parsed(event, SecretsRequest);
		if (!changes) return { values: await repos.secretValues(repo) };
		await repos.saveSecrets(repo, changes);
		return { saved: Object.keys(changes) };
	});
