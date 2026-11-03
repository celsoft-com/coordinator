import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { Refused, slotOf } from '#lib/server/model.ts';
import { answer, parsed } from '#lib/server/web/answer.ts';

const Focus = z.strictObject({ session: z.string().min(1) });

/** Sean picked a Session in the sidebar: switch Herdr to its pane, while it has one. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { system } = event.locals.served;
		const s = system.bus.session((await parsed(event, Focus)).session);
		if (s.ended || !s.pane || !(await system.herdr.focus(s.pane))) throw new Refused(`${slotOf(s) ?? s.id} has no pane in Herdr`);
		return { focused: s.pane };
	});
