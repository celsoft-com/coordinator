/** The rules an issue's fields follow, shared by the server and the page so both check them the same way. */

export const ISSUE_TYPES = ['bug', 'feature', 'task', 'chore'] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];

export const SLUG_RULE = 'A slug is 1 to 40 lowercase letters, digits, or dashes, such as fix-login.';
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function isSlug(value: string): boolean {
	return SLUG_PATTERN.test(value) && !value.endsWith('-');
}

/** The nearest valid slug to any text: lowercase, runs of anything else one dash, at most 40 characters. */
export function toSlug(text: string): string {
	return text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+/, '')
		.slice(0, 40)
		.replace(/-+$/, '');
}
