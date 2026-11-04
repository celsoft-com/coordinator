import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { isHerdrError } from '#lib/server/herdr/index.ts';
import { Refused } from '#lib/server/model.ts';
import { Repo } from '#lib/schemas/repo.ts';
import { answer, parsed } from '#lib/server/web/answer.ts';

const Terminal = z.strictObject({ repo: Repo });

/** the user asked for a terminal on a kept repo: a shell on its main checkout in Herdr, switched to. Nothing goes on the bus. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { system } = event.locals.served;
		const { repo } = await parsed(event, Terminal);
		const kept = system.bus.repo(repo);
		if (!kept) throw new Refused(`${repo} is not a repo the bus keeps`);
		try {
			return { pane: await system.herdr.terminal(kept.path, repo) };
		} catch (e) {
			if (isHerdrError(e)) throw new Refused(`Herdr could not open a terminal on ${repo}: ${e.message}`);
			throw e;
		}
	});
