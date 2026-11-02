import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ locals }) => ({ csrf: locals.served.auth.csrf(locals.token!), title: locals.served.title });
