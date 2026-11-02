import type { RequestHandler } from '@sveltejs/kit';
import { Refused } from '#lib/server/model.ts';
import { answer, body } from '#lib/server/web/answer.ts';

/** Sean's Start now: run work the throttle holds at once, whatever resources say. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { id } = await body(event);
		const { system } = event.locals.served;
		const item = system.throttle.take(Number(id));
		if (!item) throw new Refused(`nothing held as ${String(id)}`);
		await system.messaging.release(item);
		return { released: item.id };
	});
