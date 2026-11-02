import type { RequestHandler } from '@sveltejs/kit';
import { Refused } from '#lib/server/model.ts';
import { answer, body } from '#lib/server/web/answer.ts';

export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const data = await body(event);
		if (!Array.isArray(data.steps)) throw new Refused('steps must be a list');
		return event.locals.served.system.cleanup.run(String(data.session ?? ''), data.steps);
	});
