/** The rename mockup's answer: repo_rename succeeds, naming the repo's new name. */
export default async function answer(_path: string, body: unknown): Promise<unknown> {
	const b = body as { type?: string; body?: { to?: string } };
	return b?.type === 'repo_rename' ? { renamed: b.body?.to } : undefined;
}
