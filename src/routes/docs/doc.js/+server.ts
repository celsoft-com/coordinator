import type { RequestHandler } from '@sveltejs/kit';
import script from '#lib/doc.js?raw';

/** The script a document loads to reach the coordinator around it: its context, live, and asking to act as the user. */
export const GET: RequestHandler = () =>
	new Response(script, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' } });
