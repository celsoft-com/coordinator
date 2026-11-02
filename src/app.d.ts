import type { Served } from '#lib/server/web/registry.ts';

declare global {
	namespace App {
		interface Locals {
			served: Served;
			token: string | null;
		}
	}
}

export {};
