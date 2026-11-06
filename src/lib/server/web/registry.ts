/** The one place SvelteKit routes get their server from. Several servers may run in one process (tests do), so each request
 * carries its server's id in a header the server itself sets, after removing any a client sent. */

import type { Drafter, Grouper, TrackNamer } from '../drafting';
import type { ResourceJob } from '../resources';
import type { System } from '../system';
import type { Auth } from './auth';

export const HEADER = 'x-coordinator-server';

export interface Served {
	system: System;
	auth: Auth;
	title: string;
	cookie: string;
	drafter: Drafter;
	namer: TrackNamer;
	grouper: Grouper;
	resources: ResourceJob;
}

const KEY = Symbol.for('coordinator.servers');
type Registry = Map<string, Served>;

function registry(): Registry {
	const g = globalThis as unknown as Record<symbol, Registry>;
	return (g[KEY] ??= new Map());
}

export function register(id: string, served: Served): void {
	registry().set(id, served);
}

export function unregister(id: string): void {
	registry().delete(id);
}

export function servedBy(id: string | null): Served | null {
	return id ? (registry().get(id) ?? null) : null;
}
