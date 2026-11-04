import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { Repo } from '#lib/schemas/repo.ts';
import { draftFree } from '#lib/server/drafting.ts';
import { answer, parsed } from '#lib/server/web/answer.ts';

const IssueDraft = z.strictObject({ text: z.string().trim().min(1, 'Say what the issue is.'), repo: Repo.or(z.literal('')).optional() });

/** Haiku's draft of a new issue from the user's text: a title, a type, and a slug free in the repo, or nothing when it could not say. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { text, repo } = await parsed(event, IssueDraft);
		const { system, drafter } = event.locals.served;
		const taken = (slug: string) => !!repo && !!system.bus.issue(`${repo}#${slug}`);
		return { draft: await draftFree(drafter, text, taken) };
	});
