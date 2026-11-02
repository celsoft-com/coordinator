import { json, type RequestHandler } from '@sveltejs/kit';
import { model } from '#lib/server/web/view.ts';

export const GET: RequestHandler = async ({ locals }) =>
	json({ ...(await model(locals.served.system)), resources: locals.served.resources.latest, throttle: locals.served.system.throttle.view() });
