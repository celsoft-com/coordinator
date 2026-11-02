import type { RequestHandler } from '@sveltejs/kit';
import { SEAN } from '#lib/server/model.ts';
import { answer, body } from '#lib/server/web/answer.ts';

/** Sean's own Messages from the page, sent as sean. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const data = await body(event);
		return event.locals.served.system.messaging.send(SEAN, data.type, data.body ?? {});
	});
