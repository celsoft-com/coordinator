import type { RequestHandler } from '@sveltejs/kit';
import { trackFor } from '#lib/server/drafting.ts';
import { Refused } from '#lib/server/model.ts';
import { answer, body } from '#lib/server/web/answer.ts';

/** A track to work an issue on: its slug when no track the bus knows has that name, else one Haiku names to stand apart. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { issue: address } = await body(event);
		const { system, namer } = event.locals.served;
		const issue = typeof address === 'string' ? system.bus.issue(address) : null;
		if (!issue) throw new Refused(`no issue ${String(address)}`);
		const tracks = new Set(system.bus.sessions().map((s) => s.track));
		const text = issue.description ? `${issue.title}\n\n${issue.description}` : issue.title;
		return { slug: issue.slug, ...(await trackFor(namer, issue.slug, text, (t) => tracks.has(t))) };
	});
