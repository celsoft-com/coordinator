/** What names a repo, shared by the server and the page: org/repo, and the GitHub URLs that point to one. */

import { z } from 'zod';

export const REPO_RULE = 'Name a repo: org/repo, or a GitHub URL to one.';

// GitHub's own rules: an org is letters, digits, and single dashes, at most 39; a repo is at most 100 of letters, digits, ., _, and -.
export const ORG = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;

export function isRepo(value: string): boolean {
	const [org, name, ...rest] = value.split('/');
	return !rest.length && ORG.test(org) && name !== undefined && NAME.test(name) && !/^\.+$/.test(name) && !/\.git$/i.test(name);
}

export const Repo = z.string().refine(isRepo, REPO_RULE);

/** A repo's short name, as its own Herdr space shows it: its org's initials, the first letter of each word lowercased, then
 * its name, such as cc/coordinator for celsoft-com/coordinator. */
export function shortRepo(repo: string): string {
	const [org, name] = repo.split('/');
	const initials = org.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toLowerCase()).join('');
	return initials ? `${initials}/${name}` : name;
}

/** The repo and the rest of an address such as org/repo@track or org/repo#slug; the repo is '' when there is none. */
export function splitAt(value: string, mark: '@' | '#'): [string, string] {
	const at = value.indexOf(mark);
	return at < 0 ? ['', value] : [value.slice(0, at), value.slice(at + 1)];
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
