/** What names a document, shared by the server and the page: its name in its scope, and the path it is served at. A document's
 * identity is its scope, an issue today, and its name there: org/repo#slug/name, served at /docs/org/repo/slug/name. */

import { z } from 'zod';
import { isIssue } from './issue';

export const DOC_NAME_RULE = "A document's name is 1 to 40 lowercase letters, digits, or dashes, such as store-design.";
const NAME = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

/** What a document's page may do in its frame: run scripts, open tabs, and send forms, but never as the coordinator's own page, since
 * without allow-same-origin its origin is opaque. */
export const DOC_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads';

export const DocName = z.string().regex(NAME, DOC_NAME_RULE);

export interface DocId {
	/** Its scope: the issue it belongs to, org/repo#slug. */
	issue: string;
	name: string;
}

export const docAddress = (d: DocId) => `${d.issue}/${d.name}`;

/** The path a document's own page is served at. */
export function docPath(d: DocId): string {
	const [repo, slug] = d.issue.split('#');
	return `/docs/${repo}/${slug}/${d.name}`;
}

/** The document a path or link names, when it is one of the bus's document pages; null otherwise. */
export function docOfPath(pathOrLink: string): DocId | null {
	let path = pathOrLink;
	if (/^https?:\/\//.test(path)) {
		try {
			path = new URL(path).pathname;
		} catch {
			return null;
		}
	}
	const m = path.replace(/\/+$/, '').match(/^\/docs\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/);
	if (!m) return null;
	const issue = `${m[1]}/${m[2]}#${m[3]}`;
	return isIssue(issue) && NAME.test(m[4]) ? { issue, name: m[4] } : null;
}
