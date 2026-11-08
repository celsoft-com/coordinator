/** A live mockup: the real Web Page, its requests answered from mock state instead of a server. */

import { mount } from 'svelte';
import '#lib/service-dark/tokens.css';
import '#lib/service-dark/bundle.css';
import '../src/app.css';
import '#lib/icons.ts';
import App from '../src/routes/+page.svelte';
import state from 'mock:state';
import answer from 'mock:answers';

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
	const path = new URL(String(input), location.href).pathname.replace(/^.*\//, '');
	const body = init?.body ? JSON.parse(String(init.body)) : undefined;
	const out = await answer(path, body, state);
	return json(out ?? (path === 'state.json' ? state : {}));
};

mount(App, { target: document.body, props: { data: { csrf: 'mockup', title: 'Coordinator' } } as never });
