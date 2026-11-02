import type { RequestHandler } from '@sveltejs/kit';
import { Refused, slotOf } from '#lib/server/model.ts';
import { answer, body } from '#lib/server/web/answer.ts';

/** Sean picked a Session in the sidebar: switch Herdr to its pane, while it has one. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { system } = event.locals.served;
		const s = system.bus.session(String((await body(event)).session));
		if (s.ended || !s.pane || !(await system.herdr.focus(s.pane))) throw new Refused(`${slotOf(s) ?? s.id} has no pane in Herdr`);
		return { focused: s.pane };
	});
