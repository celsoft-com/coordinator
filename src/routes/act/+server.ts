import type { RequestHandler } from '@sveltejs/kit';
import { USER } from '#lib/server/model.ts';
import { answer, body } from '#lib/server/web/answer.ts';
import { PAGE, throughVia } from '#lib/server/via.ts';

/** The user's own Messages from the page, sent as user. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const data = await body(event);
		return throughVia(PAGE, () => event.locals.served.system.messaging.send(USER, data.type, data.body ?? {}));
	});
