import { error } from '@sveltejs/kit';
import { docAddress, docOfPath } from '#lib/schemas/doc.ts';
import type { PageServerLoad } from './$types';

/** A document's own page, the link agents hand out: paired like the rest of the page. */
export const load: PageServerLoad = ({ locals, params }) => {
	const doc = docOfPath(`/docs/${params.org}/${params.repo}/${params.slug}/${params.name}`);
	if (!doc || !locals.served.system.docs.get(doc)) error(404, 'No such document');
	return { csrf: locals.served.auth.csrf(locals.token!), title: locals.served.title, address: docAddress(doc) };
};
