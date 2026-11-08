import { readFileSync, statSync } from 'node:fs';
import type { RequestHandler } from '@sveltejs/kit';
import { lookup } from 'mrmime';
import { DOC_SANDBOX, docOfPath } from '#lib/schemas/doc.ts';

/** A document's files, for the sandboxed frame that shows it: readable by its key alone, since the frame sends no cookie, and served
 * with a sandbox of their own, so a page opened here directly still never runs as the coordinator's page. A version is replaced
 * in place until its issue's work lands, so a browser asks again every time, answered 304 while the file is unchanged. */
export const GET: RequestHandler = ({ params, locals, request }) => {
	const doc = docOfPath(`/docs/${params.org}/${params.repo}/${params.slug}/${params.name}`);
	const version = Number(params.version);
	const file = doc && Number.isInteger(version) ? locals.served.system.docs.file(doc, params.key!, version, params.file ?? '') : null;
	if (!file) return new Response('not found', { status: 404 });
	const { mtimeMs, size } = statSync(file);
	const etag = `"${Math.floor(mtimeMs).toString(36)}-${size.toString(36)}"`;
	const cache = { ETag: etag, 'Cache-Control': 'private, no-cache' };
	if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: cache });
	return new Response(readFileSync(file), {
		headers: {
			...cache,
			'Content-Type': lookup(file) ?? 'application/octet-stream',
			'Content-Security-Policy': `sandbox ${DOC_SANDBOX}`,
			// The sandboxed frame's origin is opaque, so its own fetches, such as the plan renderer's plan.json, are cross-origin.
			'Access-Control-Allow-Origin': '*',
			'X-Content-Type-Options': 'nosniff',
			'Referrer-Policy': 'no-referrer'
		}
	});
};
