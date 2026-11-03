/** A mockup's answers to the page's requests other than its state: none, since the flow can be assumed.
 *  A plan about a response itself (a validation message, a specific behavior) passes its own file with --answers. */
export default async function answer(_path: string, _body: unknown): Promise<unknown> {
	return undefined;
}
