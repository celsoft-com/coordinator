import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { Refused, slotOf, type Session } from '#lib/server/model.ts';
import { answer, parsed } from '#lib/server/web/answer.ts';
import { get } from '#lib/server/log.ts';

const LOG = get('focus');

const Focus = z.strictObject({ session: z.string().min(1) });

/** Why Herdr has no pane to switch to for the Session, or null when it should have one. */
function paneless(s: Session, name: string): string | null {
	if (s.state === 'paused') return `${name} was paused by the throttle when memory ran short, so it has no pane in Herdr. It comes back on its own once memory recovers.`;
	if (s.ended) return `${name} ended (${s.state}), so its pane is closed. Message it to bring it back.`;
	if (!s.pane) return `${name} has no pane in Herdr yet; it is still starting.`;
	return null;
}

/** The user picked a Session: put its names in Herdr right, then switch Herdr to its pane, or say why Herdr cannot. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { system } = event.locals.served;
		const s = system.bus.session((await parsed(event, Focus)).session);
		const name = slotOf(s) ?? s.id;
		const why = paneless(s, name);
		if (why) throw new Refused(why);
		await system.layout.tidy(s).catch((e: Error) => LOG.warning('naming %s in Herdr before switching to it: %s', name, e.message));
		const refused = await system.herdr.focus(s.pane!);
		if (refused) throw new Refused(`Herdr could not switch to the pane of ${name}: ${refused}`);
		return { focused: s.pane };
	});
