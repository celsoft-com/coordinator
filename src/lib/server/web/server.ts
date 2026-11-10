/** The one process: the bus, its API for Ports on 127.0.0.1, the Web Page, and the loops that track Herdr, wake Sessions,
 * keep the console up, and sample the machine's resources. */

import type { InstalledGroup } from '../userSkills';
import type { GitHubApi } from '../github';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join, resolve } from 'node:path';
import { Home } from '../home';
import { pathToFileURL } from 'node:url';
import { Bus } from '../bus';
import { Herdr, HerdrApi, Transport, type HerdrService } from '../herdr';
import * as log from '../log';
import { isRefusal, USER } from '../model';
import { installedFolder, mainRoot, paths, ROOT } from '../paths';
import { claudeDrafter, claudeGrouper, claudeTrackNamer, type Drafter, type Grouper, type TrackNamer } from '../drafting';
import { ResourceJob } from '../resources';
import type { Resources } from '../../view';
import { System } from '../system';
import { CLI, throughVia } from '../via';
import { Auth, COOKIE } from './auth';
import { HEADER, register, unregister } from './registry';
import { PROTOCOL, PROTOCOL_HEADER } from '../../../port/port';

/** The Port protocols this server answers: its own, and every older one it still can. */
export const PROTOCOLS = [0, PROTOCOL];

export const WEB_PORT = 8787;
export const BUS_PORT = 8788;
const MAX_BODY = 65536;
const LOG = log.get('http');
const SERVER_LOG = log.get('server');

export class LiveRefused extends Error {}

/** Each coordinator folder's console has a name of its own, so two folders' consoles are never confused in Herdr; the clone's
 * keeps the plain name it always had. */
export function consoleName(root: string, installed = installedFolder() !== null): string {
	return installed ? `console-${basename(root)}` : 'console';
}

/** How the page is served: the built SvelteKit app, Vite's dev server with hot reload, or not at all. */
export type PageMode = 'build' | 'dev' | 'none';

export interface ServerConfig {
	/** The Home it serves: a coordinator folder's .coord. */
	home: string;
	/** The coordinator folder, when the Home is not its .coord: a Sandbox's is the checkout. */
	root?: string;
	/** A state folder from before Homes, copied into an empty Home once: the clone's tmp/v1 for the live bus. */
	legacy?: string | null;
	webPort?: number;
	busPort?: number;
	herdrSocket?: string | null;
	live?: boolean;
	track?: boolean;
	launches?: boolean;
	typesFolder?: string;
	developmentRoot?: string | null;
	title?: string;
	page?: PageMode;
	herdr?: HerdrService;
	/** Who drafts a new issue from the user's text: Haiku through claude, unless a test stands in. */
	drafter?: Drafter;
	/** Who names a new track when an issue's slug is already one: Haiku through claude, unless a test stands in. */
	namer?: TrackNamer;
	/** Who groups a repo's free issues into the few one agent should do together: Sonnet through claude, unless a test stands in. */
	grouper?: Grouper;
	/** Whether the console runs on a new bus, until the user changes the setting: a Sandbox's starts off. */
	console?: boolean;
	/** The console's name, its Session's title and track. */
	consoleName?: string;
	/** Let Landings push and open PRs on a server that is not the live one, as a test against local remotes does. */
	pushes?: boolean;
	github?: GitHubApi;
	/** The skills Claude has in ~/.claude/skills, unless a test names its own. */
	installed?: () => InstalledGroup[];
	/** How the resources job samples the machine: from macOS, unless a test stands in. */
	sample?: () => Promise<Resources>;
}

/** A server never takes the live Home unless told it is the live one, so a sandbox cannot take it over. */
export function checkHome(config: ServerConfig): void {
	const home = resolve(config.home);
	const live = resolve(paths.liveHome());
	if (home === live && !config.live) throw new LiveRefused(`${config.home} is the live bus; start with --live to serve it`);
	if (config.live && home !== live) throw new LiveRefused(`--live serves only ${paths.liveHome()}`);
	if (config.live && !paths.isMainCheckout())
		throw new LiveRefused(
			`${ROOT} is a worktree; the live bus runs only from the main checkout, ${mainRoot()}. Run mise run sandbox here instead`
		);
}

function listen(server: HttpServer, port: number): Promise<number> {
	return new Promise((ok, fail) => {
		server.once('error', fail);
		server.listen(port, '127.0.0.1', () => ok((server.address() as AddressInfo).port));
	});
}

function reply(res: ServerResponse, code: number, body: unknown): void {
	const data = JSON.stringify(body);
	res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(data), 'Cache-Control': 'no-store' });
	res.end(data);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
	let size = 0;
	const chunks: Buffer[] = [];
	for await (const chunk of req) {
		size += (chunk as Buffer).length;
		if (size > MAX_BODY) throw new BadRequest('request too large');
		chunks.push(chunk as Buffer);
	}
	let data: unknown;
	try {
		data = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
	} catch {
		throw new BadRequest('body is not JSON');
	}
	if (!data || typeof data !== 'object' || Array.isArray(data)) throw new BadRequest('body must be an object');
	return data as Record<string, unknown>;
}

export class BadRequest extends Error {
	readonly refusal = true;
}

export class Server {
	readonly config: ServerConfig;
	readonly home: Home;
	readonly id = randomUUID();
	readonly auth: Auth;
	readonly bus: Bus;
	readonly system: System;
	readonly busHttp: HttpServer;
	readonly webHttp: HttpServer;
	ports: [number, number] = [0, 0];
	private stopping = false;
	readonly resources: ResourceJob;
	private loops: Promise<void>[] = [];
	private closePage: (() => Promise<void>) | null = null;

	constructor(config: ServerConfig) {
		checkHome(config);
		this.home = new Home(resolve(config.home), config.root ?? null);
		const loosened = this.home.prepare(config.legacy ?? null);
		log.toFile(this.home.logs);
		for (const path of loosened) SERVER_LOG.warning('%s was readable by others; it is now private to you', path);
		this.config = config;
		this.auth = new Auth(join(this.home.state, 'web'));
		this.auth.seanToken();
		this.bus = new Bus(this.home.bus, { config: this.home.config, root: this.home.root, records: this.home.path });
		for (const p of this.bus.recordProblems()) SERVER_LOG.warning('.coord/%s skipped: %s', p.file, p.detail);
		this.busHttp = createServer((req, res) => void this.busApi(req, res));
		this.webHttp = createServer();
		this.resources = new ResourceJob(config.sample);
		const herdr = config.herdr ?? new Herdr(new HerdrApi(new Transport(config.herdrSocket)));
		// The bus URL needs the bus port, known once it listens; launches read it only after start.
		this.system = new System(this.bus, this.home.state, '', {
			herdr, typesFolder: config.typesFolder, ownTypes: this.home.agents, launches: config.launches ?? true,
			console: config.consoleName ?? consoleName(this.home.root),
			pushes: config.pushes ?? !!config.live, github: config.github, installed: config.installed
		});
		if (config.developmentRoot && !('development_root' in this.bus.storedSettings()))
			this.system.config.change({ development_root: config.developmentRoot });
		if (config.console !== undefined && !('console' in this.bus.storedSettings())) this.system.config.change({ console: config.console });
	}

	get cookie(): string {
		// Browsers keep cookies by host, not port, so each server's cookie is named by its port to keep pairings apart.
		return `${COOKIE}_${this.ports[1]}`;
	}

	async start(): Promise<void> {
		await this.system.config.learnName();
		const busPort = await listen(this.busHttp, this.config.busPort ?? BUS_PORT);
		this.system.launcher.busUrl = `http://127.0.0.1:${busPort}`;
		this.system.landings.busUrl = this.system.launcher.busUrl;
		const page = await this.pageHandler();
		this.webHttp.on('request', (req: IncomingMessage, res: ServerResponse) => {
			delete req.headers[HEADER];
			req.headers[HEADER] = this.id;
			page(req, res);
		});
		const webPort = await listen(this.webHttp, this.config.webPort ?? WEB_PORT);
		this.ports = [busPort, webPort];
		this.system.docs.base = `http://127.0.0.1:${webPort}/`;
		register(this.id, {
			system: this.system, auth: this.auth, title: this.config.title ?? 'Coordinator', cookie: this.cookie,
			drafter: this.config.drafter ?? claudeDrafter(),
			namer: this.config.namer ?? claudeTrackNamer(),
			grouper: this.config.grouper ?? claudeGrouper(),
			resources: this.resources
		});
		this.loops.push(this.resources.run(() => this.stopping, (r) => void this.system.throttle.step(r)));
		this.system.skills.rereadAll().catch((e) => LOG.warning(`Profiles could not be read: ${(e as Error).message}`));
		if (this.config.track ?? true)
			this.loops.push(
				this.system.tracker.run(() => this.stopping),
				this.system.layout.run(() => this.stopping),
				this.system.waker.run(() => this.stopping),
				this.system.console.run(() => this.stopping),
				this.system.landings.run(() => this.stopping),
				this.system.writes.run(() => this.stopping)
			);
		if (this.system.landings.pushes) this.loops.push(this.system.landings.checkouts.run(() => this.stopping));
		// The logins: imported once, every kept repo's config written, and each login checked, without holding up the start.
		if (this.config.track ?? true) this.system.logins.start().catch((e) => LOG.warning(`logins could not start: ${(e as Error).message}`));
	}

	private async pageHandler(): Promise<(req: IncomingMessage, res: ServerResponse) => void> {
		const mode = this.config.page ?? 'build';
		const notFound = (_req: IncomingMessage, res: ServerResponse) => reply(res, 404, { error: 'not found' });
		if (mode === 'none') return notFound;
		if (mode === 'dev') {
			const { createServer: vite } = await import('vite');
			// Any host: the server listens on 127.0.0.1 only, reached through tailscale serve, and the page sits behind pairing.
			const dev = await vite({ root: ROOT, appType: 'custom', server: { middlewareMode: true, allowedHosts: true, ws: { server: this.webHttp } } });
			this.closePage = () => dev.close();
			return (req, res) => dev.middlewares(req, res, () => notFound(req, res));
		}
		const built = join(ROOT, 'build', 'handler.js');
		if (!existsSync(built)) throw new Error(`the page is not built: run vite build (no ${built})`);
		const { handler } = await import(pathToFileURL(built).href);
		return (req, res) => handler(req, res, () => notFound(req, res));
	}

	async stop(): Promise<void> {
		this.stopping = true;
		unregister(this.id);
		await this.closePage?.();
		for (const s of [this.busHttp, this.webHttp]) {
			s.closeAllConnections();
			await new Promise<void>((ok) => s.close(() => ok()));
		}
	}

	/** For Ports and the user's commands on this Mac; every Session's call carries its token. */
	private async busApi(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const path = new URL(req.url ?? '/', 'http://x').pathname;
		try {
			const auth = req.headers.authorization ?? '';
			const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : null;
			// The user's own commands on this Mac act as user with the token in the Home; a Landing Script with its Run Token.
			const via = this.auth.isUser(bearer) ? CLI : this.system.landings.runTokens.via(bearer);
			if (path === '/api/state' || path === '/api/user') {
				if (!via) return reply(res, 401, { error: "not the user's token" });
				if (req.method === 'GET' && path === '/api/state') return reply(res, 200, this.bus.snapshot());
			}
			if (req.method === 'GET') return reply(res, 404, { error: 'not found' });
			if (path === '/api/user') {
				const data = await readJson(req);
				return reply(res, 200, await throughVia(via!, () => this.system.messaging.send(USER, data.type, data.body ?? {})));
			}
			if (path !== '/api/send') return reply(res, 404, { error: 'not found' });
			// A Port from before protocols sends none; one newer than this server knows is told to come back on a restart.
			const protocol = Number(req.headers[PROTOCOL_HEADER.toLowerCase()] ?? 0);
			if (!PROTOCOLS.includes(protocol))
				return reply(res, 426, { error: `your Port speaks protocol ${protocol}, which this coordinator (protocols ${PROTOCOLS.join(', ')}) does not; ask the user to resume you, which starts a Port that matches` });
			const me = bearer ? this.bus.byToken(bearer) : null;
			if (!me) return reply(res, 401, { error: 'unknown token' });
			const data = await readJson(req);
			reply(res, 200, await this.system.messaging.sendFrom(me, data.type, data.body ?? {}));
		} catch (e) {
			if (isRefusal(e)) {
				LOG.warning('refused %s %s: %s', req.method, path, e.message);
				return reply(res, 400, { error: e.message });
			}
			SERVER_LOG.exception(e, 'a request from %s failed', req.socket.remoteAddress ?? '?');
			reply(res, 500, { error: 'internal error' });
		}
	}
}
