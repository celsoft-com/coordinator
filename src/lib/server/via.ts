/** Via: the door a user's action came through (the page, the CLI, or a Landing Script run), kept on each Message it sends,
 * so the bus records where every action as the user came from. */

import { AsyncLocalStorage } from 'node:async_hooks';

export const PAGE = 'page';
export const CLI = 'cli';

const store = new AsyncLocalStorage<string>();

/** Run an action as the user, with every Message it records marked as coming through via. */
export function throughVia<T>(via: string, act: () => T): T {
	return store.run(via, act);
}

/** The door of the user's action under way, or null outside one. */
export function currentVia(): string | null {
	return store.getStore() ?? null;
}
