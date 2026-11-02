import { json, type RequestHandler } from '@sveltejs/kit';
import { SESSION_DAYS } from '#lib/server/web/auth.ts';
import { body } from '#lib/server/web/answer.ts';

/** Redeem a pairing code for this server's cookie. Posted as JSON, so SvelteKit's form check never sees it. */
export const POST: RequestHandler = async (event) => {
	const { served } = event.locals;
	const data = await body(event).catch(() => ({}) as Record<string, unknown>);
	const token = served.auth.redeem(String(data.code ?? ''));
	if (!token) return json({ error: 'That code did not work.' }, { status: 403 });
	event.cookies.set(served.cookie, token, { path: '/', maxAge: SESSION_DAYS * 86400, httpOnly: true, secure: true, sameSite: 'strict' });
	return json({ paired: true });
};
