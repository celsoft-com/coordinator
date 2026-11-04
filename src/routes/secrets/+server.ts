import type { RequestHandler } from '@sveltejs/kit';
import { SecretsRequest } from '#lib/schemas/secrets.ts';
import { answer, parsed } from '#lib/server/web/answer.ts';

/** the user's open Secrets view: the values read from a repo's checkout's or a slot's worktree's .env.secrets, with a slot's
 * names and states, or some of them saved there. Nothing goes on the bus, and a refusal names fields, never a value. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { repos } = event.locals.served.system;
		const { changes, ...target } = await parsed(event, SecretsRequest);
		if (!changes) return { values: await repos.secretValues(target), ...('slot' in target && { secrets: await repos.secretsView(target) }) };
		await repos.saveSecrets(target, changes);
		return { saved: Object.keys(changes) };
	});
