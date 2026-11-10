import type { RequestHandler } from '@sveltejs/kit';
import { PAGE, throughVia } from '#lib/server/via.ts';
import { z } from 'zod';
import { USER } from '#lib/server/model.ts';
import { answer, parsed } from '#lib/server/web/answer.ts';

const Release = z.strictObject({ id: z.coerce.number().int().min(1) });

/** The user's Start now: run work the throttle holds at once, whatever resources say, as user through the bus. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { id } = await parsed(event, Release);
		return throughVia(PAGE, () => event.locals.served.system.messaging.send(USER, 'start_now', { held: id }));
	});
