/** What names a repo, shared by the server and the page: org/repo, and the GitHub URLs that point to one. */

export const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const REPO_RULE = 'Name a repo: org/repo, or a GitHub URL to one.';

export function isRepo(value: string): boolean {
	return REPO_PATTERN.test(value) && !value.endsWith('.git');
}

/** The org/repo a text names: org/repo itself, or any GitHub URL to the repo or a page in it (https, a bare github.com
 * path, git@github.com: and its per-org aliases, ssh://), with .git dropped; null when it names none. */
export function repoFrom(input: string): string | null {
	let rest = input.trim().replace(/^git\+/, '');
	const scp = rest.match(/^[\w.-]+@github\.com(?:-[\w.-]+)?:(.+)$/i);
	if (scp) rest = scp[1];
	else {
		const url = rest.match(/^(?:(?:https?|ssh|git):\/\/)?(?:[\w.-]+@)?(?:www\.)?github\.com(?:-[\w.-]+)?(?::\d+)?\/(.+)$/i);
		if (url) rest = url[1];
		else if (/^[a-z][a-z0-9+.-]*:/i.test(rest)) return null;
	}
	const [org, name] = rest.split(/[?#]/, 1)[0].split('/');
	if (!org || !name) return null;
	const repo = `${org}/${name.replace(/\.git$/i, '')}`;
	return isRepo(repo) ? repo : null;
}
