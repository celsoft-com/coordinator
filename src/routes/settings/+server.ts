import type { RequestHandler } from '@sveltejs/kit';
import { describe } from '#lib/server/settings.ts';
import { answer, body } from '#lib/server/web/answer.ts';

export const POST: RequestHandler = (event) =>
	answer(event, async () => ({ settings: describe(event.locals.served.system.config.change(await body(event))) }));
