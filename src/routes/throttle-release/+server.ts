import type { RequestHandler } from '@sveltejs/kit';
import { SEAN } from '#lib/server/model.ts';
import { answer, body } from '#lib/server/web/answer.ts';

/** Sean's Start now: run work the throttle holds at once, whatever resources say, as sean through the bus. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { id } = await body(event);
		return event.locals.served.system.messaging.send(SEAN, 'start_now', { held: Number(id) });
	});
