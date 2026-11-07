import { readFileSync } from 'node:fs';
import type { RequestHandler } from '@sveltejs/kit';
import { lookup } from 'mrmime';
import { DOC_SANDBOX, docOfPath } from '#lib/schemas/doc.ts';

/** A document's files, for the sandboxed frame that shows it: readable by its key alone, since the frame sends no cookie, and served
 * with a sandbox of their own, so a page opened here directly still never runs as the coordinator's page. */
export const GET: RequestHandler = ({ params, locals }) => {
	const doc = docOfPath(`/docs/${params.org}/${params.repo}/${params.slug}/${params.name}`);
	const version = Number(params.version);
	const file = doc && Number.isInteger(version) ? locals.served.system.docs.file(doc, params.key!, version, params.file ?? '') : null;
	if (!file) return new Response('not found', { status: 404 });
	return new Response(readFileSync(file), {
		headers: {
			'Content-Type': lookup(file) ?? 'application/octet-stream',
			'Content-Security-Policy': `sandbox ${DOC_SANDBOX}`,
			// The sandboxed frame's origin is opaque, so its own fetches, such as the plan renderer's plan.json, are cross-origin.
			'Access-Control-Allow-Origin': '*',
			'X-Content-Type-Options': 'nosniff',
			'Referrer-Policy': 'no-referrer',
			'Cache-Control': 'private, max-age=31536000, immutable'
		}
	});
};
