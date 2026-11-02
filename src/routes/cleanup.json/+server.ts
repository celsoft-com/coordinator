import type { RequestHandler } from '@sveltejs/kit';
import { answer } from '#lib/server/web/answer.ts';

export const GET: RequestHandler = (event) =>
	answer(event, () => event.locals.served.system.cleanup.preview(event.url.searchParams.get('s') ?? ''));
