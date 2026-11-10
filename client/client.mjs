/** The Bus Client: what a Landing Script imports as `@celsoft/coordinator/client` to act on the bus as the user, with the
 * Run Token the server gave its run. */

const url = process.env.COORDINATOR_BUS;
const token = process.env.COORDINATOR_TOKEN;

/** The slot this run is for, org/repo@track: the scope of the run; ask the bus (bus.send('slot', { slot })) for the rest. */
export const slot = process.env.COORDINATOR_SLOT ?? null;

async function call(path, body) {
	if (!url || !token) throw new Error('no bus to reach: the coordinator runs this script as a Landing Script, which gives it one');
	const r = await fetch(url + path, {
		method: body === undefined ? 'GET' : 'POST',
		headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: AbortSignal.timeout(60_000)
	});
	const data = await r.json();
	if (!r.ok) throw new Error(String(data.error ?? r.statusText));
	return data;
}

export const bus = {
	/** Send a Message Type of the catalog as the user, with its body; answers with the bus's answer, or throws its refusal. */
	send: (type, body = {}) => call('/api/user', { type, body }),
	/** The whole bus, as the user sees it. */
	state: () => call('/api/state')
};
