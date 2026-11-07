/** The plan for attaching folders: the FileBrowser's folders under ~, as the folders Message Type will answer them. */
const TREE: Record<string, string[]> = {
	'~': ['Desktop', 'Development', 'Documents', 'Downloads'],
	'~/Development': ['repos', 'worktrees'],
	'~/Development/repos': ['acme', 'seanodell'],
	'~/Development/repos/acme': ['api', 'infra', 'skills', 'web'],
	'~/Development/repos/seanodell': ['common-skills', 'dotfiles', 'draw'],
	'~/Development/repos/seanodell/common-skills': ['skills'],
	'~/Development/repos/seanodell/common-skills/skills': ['seanodell-code-quality', 'seanodell-git-workflow', 'seanodell-herdr', 'seanodell-mise']
};

export default async function answer(path: string, body: { type?: string; body?: Record<string, unknown> }): Promise<unknown> {
	if (!path.endsWith('act') || body.type !== 'folders') return undefined;
	const at = String(body.body?.path ?? '~');
	return { path: at, entries: (TREE[at] ?? []).map((name) => ({ name, path: `${at}/${name}`, type: 'folder' })) };
}
