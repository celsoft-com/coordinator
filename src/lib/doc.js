// The coordinator's document script, served at /docs/doc.js. A document loads it to reach the coordinator's page around it:
//   coordinator.context()         resolves to what the bus knows of the document: itself, its repo, its issue, and its slot
//   coordinator.on('change', fn)  calls fn with the context whenever any of it changes, and returns a function that stops it
//   coordinator.act(type, body)   asks to send message, issue_comment, or issue_plan as the user; the coordinator shows the
//                                 user exactly what, and resolves to the bus's answer once they confirm, or rejects
// It talks to the page around the document by postMessage; outside the coordinator, each call rejects.
(() => {
	const PROTOCOL = 'coordinator-doc/1';
	const framed = window.parent !== window;
	const pending = new Map();
	const listeners = new Set();
	let next = 0;
	let last = null;

	window.addEventListener('message', (event) => {
		if (event.source !== window.parent) return;
		const m = event.data;
		if (!m || m.protocol !== PROTOCOL) return;
		if (m.op === 'change') {
			last = m.context;
			for (const fn of listeners) fn(m.context);
			return;
		}
		const p = pending.get(m.id);
		if (!p) return;
		pending.delete(m.id);
		if (m.error) p.reject(new Error(m.error));
		else p.resolve(m.result);
	});

	function ask(op, payload) {
		if (!framed) return Promise.reject(new Error('open this document through the coordinator to reach it'));
		const id = ++next;
		return new Promise((resolve, reject) => {
			pending.set(id, { resolve, reject });
			window.parent.postMessage({ protocol: PROTOCOL, id, op, ...payload }, '*');
		});
	}

	window.coordinator = Object.freeze({
		context: () => (last ? Promise.resolve(last) : ask('context', {}).then((c) => (last = c))),
		on(event, fn) {
			if (event !== 'change') throw new Error(`no event ${event}; there is only change`);
			listeners.add(fn);
			if (framed) window.parent.postMessage({ protocol: PROTOCOL, id: 0, op: 'watch' }, '*');
			return () => listeners.delete(fn);
		},
		act: (type, body) => ask('act', { type, body })
	});
})();
