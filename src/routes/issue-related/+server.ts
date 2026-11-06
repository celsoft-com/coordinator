import type { RequestHandler } from '@sveltejs/kit';
import { z } from 'zod';
import { IssueAddress } from '#lib/schemas/issue.ts';
import { addressOfIssue, Refused, unclosed, type Issue } from '#lib/server/model.ts';
import { answer, parsed } from '#lib/server/web/answer.ts';

const IssueRelated = z.strictObject({ issue: IssueAddress });

/** The few of the repo's other free issues that share this one's context, as Sonnet reads them: the ones a new track's agent could hold
 * with it. Only open issues no slot holds, waiting on nothing and naming no follower repos, are weighed. */
export const POST: RequestHandler = (event) =>
	answer(event, async () => {
		const { issue: address } = await parsed(event, IssueRelated);
		const { system, relater } = event.locals.served;
		const issue = system.bus.issue(address);
		if (!issue) throw new Refused(`no issue ${address}`);
		const text = (i: Issue) => (i.description ? `${i.title}\n\n${i.description}` : i.title);
		const others = system.bus.issues().filter((i) =>
			i.repo === issue.repo && i.slug !== issue.slug && unclosed(i) && !i.holder && !i.followers.length && !system.issues.waitingOn(i).length);
		const found = await relater({ slug: issue.slug, text: text(issue) }, others.map((i) => ({ slug: i.slug, text: text(i) })));
		return { related: (found ?? []).map((r) => ({ issue: addressOfIssue(others.find((o) => o.slug === r.slug)!), why: r.why })) };
	});
