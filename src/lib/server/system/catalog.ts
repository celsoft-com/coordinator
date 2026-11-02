/** What every wired Session is told it can use: Agent Types, Message Types, the Sessions on the bus, and the repos. */

import { createHash } from 'node:crypto';
import { catalogOf, startable, type AgentType } from '../agentTypes';
import type { Bus } from '../bus';
import { Catalog, catalogEntry, TYPES } from '../messages';
import { isLive, slotOf } from '../model';
import type { Repos } from '../repos';
import { allStages } from '../stages';
import type { Config } from './config';

function stable(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
	if (value && typeof value === 'object')
		return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(',')}}`;
	return JSON.stringify(value);
}

export class Catalogs {
	constructor(
		readonly bus: Bus,
		readonly types: Record<string, AgentType>,
		readonly repos: Repos,
		readonly config: Config
	) {}

	/** The catalog as a Session reads it: only the Message Types it may send, all of them when null. */
	async current(allowed: readonly string[] | null = null): Promise<Catalog> {
		const slots = this.bus.sessions().filter(isLive).map(slotOf).filter((a): a is string => !!a).sort();
		const stages = allStages(this.bus.registeredStages()).map(({ name, usage }) => ({ name, usage }));
		return new Catalog(Object.values(this.types).filter(startable).map(catalogOf), slots, await this.repoList(), allowed, stages);
	}

	/** What a change to the catalog's tools means: every Agent Type as defined, every Message Type with its schema, and every stage registered. */
	fingerprint(): string {
		const tools = {
			agents: Object.values(this.types), messages: Object.values(TYPES).map(catalogEntry),
			stages: this.bus.registeredStages().map(({ name, usage }) => ({ name, usage }))
		};
		return createHash('sha256').update(stable(tools)).digest('hex');
	}

	/** Note a changed catalog, as after a restart that brought new or changed Message or Agent Types. */
	check(): boolean {
		return this.bus.fingerprintCatalog(this.fingerprint());
	}

	repoList(): Promise<string[]> {
		return this.repos.list(this.config.developmentPath());
	}
}
