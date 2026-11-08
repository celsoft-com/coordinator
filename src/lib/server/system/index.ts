/** The system's services, each with one responsibility, wired together: settings, the catalog, the launcher, slots, issues,
 * the repos, Landings, messaging, Wake-Ups, tracking Herdr, cleanup, the throttle, and the console. */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Docs } from '../docs';
import { BUS, USER } from '../model';
import { hostname } from 'node:os';
import * as agentTypes from '../agentTypes';
import type { Bus } from '../bus';
import { Herdr, type HerdrService } from '../herdr';
import { Catalogs } from './catalog';
import { Cleanup } from './cleanup';
import { Config } from './config';
import { Console } from './console';
import { Followers } from './followers';
import { Issues } from './issues';
import { Landings } from './landings';
import { GitHub, type GitHubApi } from '../github';
import { Logins } from './logins';
import { RepoRegistry } from './repos';
import { Slots } from './slots';
import { Launcher } from './launcher';
import { Messaging } from './messaging';
import { Throttle } from './throttle';
import { Layout } from './layout';
import { Tracker } from './tracker';
import { Waker } from './waker';
import { Skills, type SkillFolder } from './skills';
import { RepoWrites } from './repoWrites';
import type { InstalledGroup } from '../userSkills';
import { Events } from './events';

/** Agents running when landing through the bus arrived keep their old permissions until relaunched, so each is told once. */
const LANDING_NOTICE = 'landing-through-the-bus';
const LANDING_TEXT =
	"From the bus: your work now reaches GitHub only through the bus. Do not git push or change GitHub with gh, even if this " +
	"session still lets you: send push to put your branch on GitHub, and land to land finished work (the catalog has both, and github for " +
	"reading your PR). land checks your branch is committed and on the latest origin default branch and lands it the repo's way.";
/** Agents running when gh reads were allowed still have gh denied until relaunched, so each is told once. */
const GH_READS_NOTICE = 'gh-reads';
const GH_READS_TEXT =
	"From the bus: agents may now read GitHub with gh (gh run view --log-failed for a failed check's log, gh pr checks, gh pr " +
	"view, gh issue view; through the github skill's gh-org for another org's account), for any repo, including the repos of " +
	'slots you lead. Every gh write stays denied. This session started before it, so gh may stay denied here until it is restarted.';

export interface SystemOptions {
	herdr?: HerdrService;
	typesFolder?: string;
	launches?: boolean;
	/** Each agent's memory, for the throttle: from ps, unless a test stands in. */
	agentMemory?: (ids: string[]) => Promise<Map<string, number>>;
	/** The console's name: its Session's title and track. */
	console?: string;
	/** Whether Landings may push and open PRs: only the live bus, unless a test says so. */
	pushes?: boolean;
	github?: GitHubApi;
	/** The User Skills the coordinator ships, unless a test names its own. */
	skills?: () => SkillFolder[];
	/** The skills Claude has in ~/.claude/skills, unless a test names its own. */
	installed?: () => InstalledGroup[];
	/** Agent Types the coordinator folder adds or replaces, in its Home. */
	ownTypes?: string;
	/** How logins run gh, git, ssh, and ssh-keygen, and the home folder its ~/.ssh is in, unless a test stands in. */
	run?: import('../github').Run;
	home?: string;
	/** This Mac's name, to notice a bus carried to another: its host name, unless a test stands in. */
	machine?: string;
}

export class System {
	readonly herdr: HerdrService;
	readonly types: Record<string, agentTypes.AgentType>;
	readonly config: Config;
	readonly repos: RepoRegistry;
	readonly catalogs: Catalogs;
	readonly launcher: Launcher;
	readonly slots: Slots;
	readonly issues: Issues;
	readonly followers: Followers;
	readonly landings: Landings;
	readonly waker: Waker;
	readonly messaging: Messaging;
	readonly tracker: Tracker;
	readonly layout: Layout;
	readonly cleanup: Cleanup;
	readonly throttle: Throttle;
	readonly console: Console;
	readonly skills: Skills;
	/** Files the page saves into kept Repos, such as Profiles: at once, or landed. */
	readonly writes: RepoWrites;
	readonly events: Events;
	readonly logins: Logins;
	readonly docs: Docs;

	/** A folder moved, or carried to another Mac: running agents are told their new root, and the user what stayed behind. */
	private noticeMove(machine: string): void {
		const last = this.bus.servedFrom(this.bus.root, machine);
		if (!last) return;
		if (last.machine !== machine) {
			const missing = (this.bus.repos() ?? []).filter((r) => !existsSync(r.path)).map((r) => r.repo);
			const text =
				`This coordinator was last served on ${last.machine}, and now on ${machine}. Its agents' conversations stayed on that Mac, so ` +
				'each slot comes back as a fresh agent, told what it was doing, when it is messaged; branches never pushed stayed there too, ' +
				'and browsers pair again.' +
				(missing.length ? ` Repos to clone again, with repo_add: ${missing.join(', ')}.` : '');
			this.bus.record(BUS, USER, 'message', { to: USER, text });
		} else if (last.root !== this.bus.root && this.bus.root)
			this.messaging.tellLive(
				`The coordinator moved from ${last.root} to ${this.bus.root}: $COORDINATOR_ROOT is now ${this.bus.root}. Your skills still ` +
					'load from the old place until you are resumed; read them from $COORDINATOR_ROOT meanwhile, and send server for the rest.'
			);
	}

	constructor(
		readonly bus: Bus,
		readonly state: string,
		busUrl: string,
		options: SystemOptions = {}
	) {
		this.herdr = options.herdr ?? new Herdr();
		this.types = agentTypes.load(options.typesFolder, options.ownTypes ?? null);
		this.config = new Config(bus);
		this.catalogs = new Catalogs(bus, this.types, (this.repos = new RepoRegistry(bus, this.config)), this.config);
		this.skills = new Skills(bus, this.types, options.skills, options.installed);
		this.launcher = new Launcher(bus, this.herdr, this.config, this.catalogs, this.types, state, busUrl, options.launches ?? true);
		this.events = new Events(bus, this.skills, this.types, () => this.config.info().user.name);
		this.launcher.profile = (repo, kind, extra) => this.skills.resolve(repo, kind, extra);
		this.launcher.launching = (slot, kind) => void this.events.fire(slot, 'agent_started', null, kind);
		this.slots = new Slots(bus, this.herdr, this.launcher);
		this.issues = new Issues(bus, this.catalogs);
		this.followers = new Followers(bus, this.launcher);
		this.waker = new Waker(bus, this.herdr, this.config, (slot) => this.launcher.stop(slot));
		this.throttle = new Throttle(bus, this.herdr, this.config, this.launcher, this.slots, options.agentMemory);
		const github = options.github ?? new GitHub();
		this.logins = new Logins(bus, github, options.pushes ?? false, options.run, options.home);
		this.landings = new Landings(bus, this.config, options.pushes ?? false, this.repos.git, github);
		this.landings.accountFor = (org) => this.logins.accountFor(org);
		this.repos.logins = this.logins;
		this.repos.stale = (repo) => this.landings.checkouts.get(repo);
		this.writes = new RepoWrites(bus, this.repos.git, github, this.landings.checkouts, options.pushes ?? false);
		this.writes.accountFor = (org) => this.logins.accountFor(org);
		this.writes.changed = (repo) => void this.skills.reread(repo);
		this.skills.writes = this.writes;
		this.skills.notify = () => bus.notify();
		this.landings.checkouts.onSynced = (repo) => void this.skills.reread(repo);
		this.docs = new Docs(join(state, 'docs'));
		this.messaging = new Messaging(bus, this.launcher, this.slots, this.issues, this.catalogs, this.waker, this.throttle, this.landings, this.followers, this.skills, this.events, this.logins);
		this.messaging.docs = this.docs;
		this.throttle.release = (item) => this.messaging.release(item);
		this.tracker = new Tracker(bus, this.herdr);
		this.tracker.turnEnded = (slot) => this.events.turnEnded(slot);
		this.layout = new Layout(bus, this.herdr, (repo) => this.launcher.checkout(repo));
		this.cleanup = new Cleanup(bus, this.herdr, this.launcher, this.issues);
		this.console = new Console(bus, this.herdr, this.launcher, this.config, state, options.console);
		// A restart that brought new or changed Message or Agent Types tells every running agent.
		if (this.catalogs.check()) this.messaging.announceCatalog();
		if (bus.noticeOnce(LANDING_NOTICE)) this.messaging.tellLive(LANDING_TEXT);
		this.noticeMove(options.machine ?? hostname());
		if (bus.noticeOnce(GH_READS_NOTICE)) this.messaging.tellLive(GH_READS_TEXT);
	}
}
