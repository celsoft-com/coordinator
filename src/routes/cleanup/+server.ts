import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { STEPS } from '#lib/server/system/cleanup.ts';
import { answer, parsed } from '#lib/server/web/answer.ts';

const Cleanup = z.strictObject({ session: z.string().min(1), steps: z.array(z.enum(STEPS)) });

export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { session, steps } = await parsed(event, Cleanup);
		return event.locals.served.system.cleanup.run(session, steps);
	});
