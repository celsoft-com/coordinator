/** A mockup's answers to the page's requests other than its state. A repo's page reads git through the bus, so it is answered
 *  from the repo in state, with no branches; every action is otherwise left unanswered, since the flow can be assumed.
 *  A plan about a response itself (a validation message, a specific behavior) passes its own file with --answers. */
import type { PageState } from '../src/lib/view.ts';

export default async function answer(path: string, body: unknown, state: PageState): Promise<unknown> {
	const sent = body as { type?: string; body?: { repo?: string } } | undefined;
	if (path !== 'act') return undefined;
	if (sent?.type === 'repos' && sent.body?.repo) {
		const repo = state.repos.find((r) => r.repo === sent.body!.repo);
		return repo && { ...repo, remote: `git@github.com:${repo.repo}.git`, branches: [], unknown_worktrees: [], issues: [] };
	}
	if (sent?.type === 'changes') return { changes: [], more: false };
	return undefined;
}
