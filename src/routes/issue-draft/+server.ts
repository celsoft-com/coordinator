import type { RequestHandler } from '@sveltejs/kit';
import { draftFree } from '#lib/server/drafting.ts';
import { Refused } from '#lib/server/model.ts';
import { answer, body } from '#lib/server/web/answer.ts';

/** Haiku's draft of a new issue from Sean's text: a title, a type, and a slug free in the repo, or nothing when it could not say. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { text, repo } = await body(event);
		if (typeof text !== 'string' || !text.trim()) throw new Refused('Say what the issue is.');
		const { system, drafter } = event.locals.served;
		const taken = (slug: string) => !!repo && !!system.bus.issue(`${repo}#${slug}`);
		return { draft: await draftFree(drafter, text, taken) };
	});
