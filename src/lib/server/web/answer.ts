/** Answering a page request: what the action returns, or 400 with why it was refused, logged as the server logs refusals. */

import { json, type RequestEvent } from '@sveltejs/kit';
import type { z } from 'zod';
import { get } from '../log';
import { invalid, isRefusal, Refused } from '../model';

const LOG = get('http');

export async function answer(event: RequestEvent, act: () => Promise<unknown> | unknown): Promise<Response> {
	try {
		return json(await act());
	} catch (e) {
		if (isRefusal(e)) {
			LOG.warning('refused %s %s: %s', event.request.method, event.url.pathname, e.message);
			return json({ error: e.message }, { status: 400 });
		}
		throw e;
	}
}

/** The request's JSON body, which must be an object. */
export async function body(event: RequestEvent): Promise<Record<string, unknown>> {
	let data: unknown;
	try {
		const text = await event.request.text();
		data = text ? JSON.parse(text) : {};
	} catch {
		throw new Refused('body is not JSON');
	}
	if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Refused('body must be an object');
	return data as Record<string, unknown>;
}

/** The request's JSON body checked against its schema, or a refusal naming each field that does not fit. */
export async function parsed<T extends z.ZodType>(event: RequestEvent, schema: T): Promise<z.infer<T>> {
	const result = schema.safeParse(await body(event));
	if (!result.success) throw invalid('', result.error);
	return result.data;
}
