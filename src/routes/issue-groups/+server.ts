import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { now, Refused, unclosed, type Issue } from '#lib/server/model.ts';
import { answer, parsed } from '#lib/server/web/answer.ts';

const IssueGroups = z.strictObject({});
let running = false;

/** Groups each repo's free issues, the ones a new track's agent could hold together, as Sonnet reads them, one call per repo at once, and
 * keeps each repo's groups on the bus for Start track to offer. Only open issues no slot holds, waiting on nothing and naming no follower
 * repos, are weighed. A repo whose call fails keeps its last grouping. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		await parsed(event, IssueGroups);
		if (running) throw new Refused('the issues are already being grouped');
		const { system, grouper } = event.locals.served;
		const text = (i: Issue) => (i.description ? `${i.title}\n\n${i.description}` : i.title);
		const free = system.bus.issues().filter((i) => unclosed(i) && !i.holder && !i.followers.length && !system.issues.waitingOn(i).length);
		const repos = [...new Set(free.map((i) => i.repo))];
		running = true;
		try {
			const found = await Promise.all(repos.map(async (repo) => {
				const weighed = free.filter((i) => i.repo === repo);
				const groups = await grouper(weighed.map((i) => ({ slug: i.slug, text: text(i) })));
				if (groups) system.bus.putGrouping(repo, { at: now(), weighed: weighed.map((i) => i.slug), groups });
				return { repo, ok: !!groups };
			}));
			return { grouped: found.filter((f) => f.ok).map((f) => f.repo), failed: found.filter((f) => !f.ok).map((f) => f.repo) };
		} finally {
			running = false;
		}
	});
