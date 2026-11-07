/** Every request but pairing needs the paired cookie, and every post its CSRF token. A document's files and its script are the
 * exception: its sandboxed frame sends no cookie, so they are read by the document's own key (docs.ts). */

import { json, redirect } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import { HEADER, servedBy } from '#lib/server/web/registry.ts';

const DOC_FILES = /^\/docs\/[^/]+\/[^/]+\/[^/]+\/[^/]+\/f\//;

export const handle: Handle = async ({ event, resolve }) => {
	const served = servedBy(event.request.headers.get(HEADER));
	if (!served) return new Response('not found', { status: 404 });
	event.locals.served = served;
	const path = event.url.pathname.replace(/\/+$/, '') || '/';
	if (path === '/pair' || path === '/docs/doc.js' || DOC_FILES.test(path) || path.startsWith('/_app/') || path.startsWith('/@') || path.startsWith('/node_modules/') || path.startsWith('/src/') || path.startsWith('/.svelte-kit/')) {
		event.locals.token = null;
		return resolve(event);
	}
	const token = event.cookies.get(served.cookie) ?? null;
	const paired = served.auth.valid(token);
	if (event.request.method === 'GET') {
		if (!paired) {
			if (path === '/state.json') return json({ error: 'not paired' }, { status: 401 });
			// Relative, so a page served under a prefix still pairs; from a document's page it climbs back to the root first.
			redirect(303, '../'.repeat(Math.max(0, path.split('/').length - 2)) + 'pair');
		}
	} else if (!paired || event.request.headers.get('x-csrf') !== served.auth.csrf(token!)) {
		return json({ error: 'not paired' }, { status: 403 });
	}
	event.locals.token = token;
	const response = await resolve(event);
	response.headers.set('Cache-Control', 'no-store');
	return response;
};
