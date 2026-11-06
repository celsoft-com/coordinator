/** The plan for busy buttons: every request takes two seconds, so each button's spinner shows before the answer. */
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export default async function answer(path: string): Promise<unknown> {
	await wait(2000);
	if (path === 'cleanup.json')
		return { session: 'mock', label: 'acme/api@retry-backoff', landed: true, stage: 'landed', changes: [], unpushed: [],
			steps: [{ step: 'stop', label: 'Stop its agent', ticked: true }, { step: 'worktree', label: 'Delete its worktree', ticked: true }, { step: 'branch', label: 'Delete its branch', ticked: true }] };
	return undefined;
}
