/** Resolves the Bus Client's name to its file; every other import resolves as Node would. */
export const NAME = '@celsoft/coordinator/client';
const CLIENT = new URL('./client.mjs', import.meta.url).href;

export async function resolve(specifier, context, next) {
	return specifier === NAME ? { url: CLIENT, shortCircuit: true } : next(specifier, context);
}
