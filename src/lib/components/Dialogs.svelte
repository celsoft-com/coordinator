<script lang="ts">
	import { usePage, type DialogKind } from '#lib/page.svelte.ts';
	import { fieldError } from '#lib/schemas/check.ts';
	import { CommitEmail, CommitName } from '#lib/schemas/login.ts';
	import { ISSUE_TYPES, IssueTitle, Slug, type IssueType } from '#lib/schemas/issue.ts';
	import { isRepo, REPO_RULE, repoFrom } from '#lib/schemas/repo.ts';
	import { caseClash, Track } from '#lib/schemas/track.ts';
	import { ago, askedPlan, groupOf, issueHash, leadOfIn, repoHash, sessionHash } from '#lib/view.ts';
	import Button from '#lib/service-dark/components/Button.svelte';
	import { fateOk, fateText, followerFate, type Fate } from '#lib/followers.ts';
	import { ACTION_VIEWS, Every, EVERY_DEFAULT, EVENTS, variablesError, variablesOf, PART_KINDS, PartName, partHash, sharedName, type Action, type EditableKind, type Event, type ProfileHandler } from '#lib/schemas/profiles.ts';
	import Tabs from '#lib/service-dark/components/Tabs.svelte';
	import Field from '#lib/service-dark/components/Field.svelte';
	import Icon from '#lib/service-dark/components/Icon.svelte';
	import Switch from '#lib/service-dark/components/Switch.svelte';
	import FileBrowser, { type FileEntry } from '#lib/service-dark/components/FileBrowser.svelte';
	import { tick, untrack } from 'svelte';
	import { CircleCheck, Play } from '@lucide/svelte';
	import Dialog from './Dialog.svelte';

	const page = usePage();
	const st = $derived(page.st);
	const opened: Record<DialogKind, boolean> = $state({
		send: false, start: false, issue: false, comment: false, close: false, cleanup: false, track: false, pass: false, repo: false, 'forget-repo': false, block: false, follower: false, 'issue-follower': false, part: false, 'part-edit': false, pick: false, respond: false, login: false, 'org-login': false, action: false
	});

	let responding = $state('');
	let response = $state('');
	let respondNote = $state('');
	const respondTo = $derived(responding ? st?.sessions[responding] : undefined);
	const respondPlan = $derived(respondTo && st ? askedPlan(st.issues, respondTo.ask) : null);

	let to = $state('');
	let text = $state('');
	let sendNote = $state('');

	let track = $state('');
	let type = $state('');
	let task = $state('');
	let leash = $state<'gated' | 'free'>('gated');
	let keepOpen = $state(false);
	let repo = $state('');
	let startNote = $state('');
	const typeDesc = $derived(st?.types.find((t) => t.name === type)?.description ?? '');

	/** What is wrong with a track for a repo, as far as the page can tell: the shared Track schema, then the repo's default
	 * branch and the tracks it shows. The server checks the rest with git. */
	function trackError(name: string, repoName: string): string {
		const t = name.trim();
		if (!t) return '';
		const shape = fieldError(Track, t);
		if (shape) return shape;
		const main = st?.repos.find((r) => r.repo === repoName)?.default_branch;
		if (main && main.toLowerCase() === t.toLowerCase()) return `${t} is the default branch of ${repoName}. Name a track of its own.`;
		const other = caseClash(t, st ? Object.values(st.sessions).map((x) => x.track) : []);
		return other ? `${t} differs from ${other} only by case. Name it ${other} or something else.` : '';
	}
	const startTrackError = $derived(trackError(track, repo));

	// A new issue is written in one box first; Haiku drafts its title, type, and slug, and then every field is the user's to edit.
	let issueStep = $state<'write' | 'edit'>('write');
	let issueRepo = $state('');
	let slug = $state('');
	let title = $state('');
	let issueType = $state<IssueType>('task');
	let description = $state('');
	let issueNote = $state('');
	const slugError = $derived(
		!slug ? '' : fieldError(Slug, slug) || (st?.issues.some((i) => i.repo === issueRepo && i.slug === slug) ? `${issueRepo}#${slug} is taken. Choose another slug.` : '')
	);
	const titleError = $derived(title ? fieldError(IssueTitle, title) : '');

	let target = $state('');
	let commentText = $state('');
	let commentNote = $state('');
	let blockOn = $state('');
	let blockNote = $state('');
	/** What an issue may wait on: any other open or held issue not already named. The bus refuses a cycle. */
	const blockable = $derived.by(() => {
		const i = st?.issues.find((x) => x.address === target);
		return (st?.issues ?? []).filter((x) => x.address !== target && !i?.blocked_by.includes(x.address) && x.state !== 'closed');
	});

	let closeText = $state('');
	let closeNote = $state('');

	let cleanup = $state<{ session: string; label: string; steps: { step: string; label: string; ticked: boolean }[]; changes: string[]; unpushed: string[]; landed: boolean; stage: string | null } | null>(null);
	let cleanupNote = $state('');

	// Working an issue: a new track for it, its agent holding the issue, or the issue passed to a slot of its repo.
	const workedIssue = $derived(st?.issues.find((i) => i.address === target));
	let trackName = $state('');
	let trackType = $state('');
	let trackTask = $state('');
	let trackNote = $state('');
	let naming = $state(false);
	let trackHint = $state('');
	const issueTrackError = $derived(trackError(trackName, workedIssue?.repo ?? ''));
	/** While the track's agent starts: its own Session joins the track's repos then, which must not read as a clash. */
	let starting = $state(false);
	/** Other issues the new agent may work in the same branch: the repo's free open issues, none blocked or with follower repos. */
	const batchable = $derived(
		(st?.issues ?? []).filter((i) => workedIssue && i.repo === workedIssue.repo && i.address !== workedIssue.address && i.state === 'open' && !i.blocked && !i.followers.length)
	);
	/** The repo's last grouping, and the worked issue's group in it: the others one agent should do with it, and why. */
	const repoGrouping = $derived(workedIssue ? st?.groupings[workedIssue.repo] : undefined);
	const group = $derived(workedIssue && st ? groupOf(st.groupings, workedIssue) : null);
	/** Those of its group still free, in the group's order: the only ones offered. */
	const suggested = $derived((group?.with ?? []).flatMap((a) => batchable.filter((i) => i.address === a)));
	/** The rest of the free issues, folded away unless shown, for the user to add by hand. */
	const unsuggested = $derived(batchable.filter((i) => !suggested.includes(i)));
	let showOthers = $state(false);
	let batched = $state<Record<string, boolean>>({});
	/** The repos already on a track by that name, which a new agent on it would join. */
	const trackRepos = $derived(
		st ? [...new Set(Object.values(st.sessions).filter((s) => s.track === trackName.trim()).map((s) => s.repo ?? ''))].sort() : []
	);
	let passTo = $state('');
	let passText = $state('');
	let passNote = $state('');
	/** Every slot the page shows in the issue's repo, the only slots that may hold it. */
	const compatible = $derived(
		st && workedIssue
			? Object.entries(st.slots)
					.filter(([slot]) => slot.startsWith(workedIssue.repo + '@'))
					.map(([slot, id]) => ({ slot, state: st.sessions[id].ended ? 'no agent running' : st.sessions[id].state }))
					.sort((a, b) => a.slot.localeCompare(b.slot))
			: []
	);

	const live = $derived(st ? Object.keys(st.slots).sort() : []);

	// Follower repos: what each would get on a lead's track, by the rules the bus checks with.
	const leadOf = $derived(st ? leadOfIn(st) : () => undefined);
	const fatesFor = (repos: string[], lead: string): Fate[] => repos.map((r) => followerFate(r, lead, leadOf));
	const blocking = (fates: Fate[], existing: boolean) => fates.filter((f) => !fateOk(f, existing));

	let followerLead = $state('');
	let followerRepo = $state('');
	let followerType = $state('');
	let followerTask = $state('');
	let followerExisting = $state(false);
	let followerNote = $state('');
	const followerChoices = $derived((st?.repos ?? []).map((r) => r.repo).filter((r) => !followerLead.startsWith(r + '@')));
	const followerFates = $derived(followerRepo ? fatesFor([followerRepo], followerLead) : []);
	const trackExistingAny = (fates: Fate[]) => fates.some((f) => f.kind === 'existing' || f.kind === 'worktree');

	let trackExisting = $state(false);
	const trackFates = $derived(workedIssue && trackName.trim() ? fatesFor(workedIssue.followers, `${workedIssue.repo}@${trackName.trim()}`) : []);
	let passExisting = $state(false);
	const passFates = $derived(workedIssue && passTo ? fatesFor(workedIssue.followers, passTo) : []);

	/** What went wrong bringing followers up, for the page's note; empty when each came up or is held. */
	const followerTrouble = (out: Record<string, any>): string =>
		(out.followers ?? []).filter((f: { outcome: string }) => f.outcome === 'failed').map((f: { slot: string; reason: string }) => `${f.slot} did not come up: ${f.reason}`).join(' ');

	let issueFollower = $state('');
	let issueFollowerNote = $state('');
	const issueFollowerChoices = $derived(
		workedIssue ? (st?.repos ?? []).map((r) => r.repo).filter((r) => r !== workedIssue.repo && !workedIssue.followers.includes(r)) : []
	);

	// Adding a repo: whatever names it is corrected to org/repo as it is typed, and Add waits until it is exactly that.
	let newRepo = $state('');
	let correctedFrom = $state('');
	let repoNote = $state('');
	const keptAlready = $derived(st?.repos.find((r) => r.repo.toLowerCase() === newRepo.toLowerCase())?.repo ?? '');
	const repoError = $derived(!newRepo.trim() ? '' : !isRepo(newRepo) ? REPO_RULE : keptAlready ? `${keptAlready} is already kept.` : '');

	function typeRepo(value: string): void {
		const named = repoFrom(value);
		if (named && named !== value) {
			correctedFrom = value.trim();
			newRepo = named;
		} else {
			if (value !== newRepo) correctedFrom = '';
			newRepo = value;
		}
	}

	$effect(() => {
		if (st && !type && st.types.length) type = st.types[0].name;
	});

	// Only a new ask opens a dialog: show reads the polled state, which must not reopen it on every poll.
	$effect(() => {
		const asked = page.dialog;
		if (asked) untrack(() => void show(asked.kind, asked.arg).finally(asked.shown));
	});

	async function show(kind: DialogKind, arg: string): Promise<void> {
		if (kind === 'send') {
			if (arg) to = arg;
			sendNote = '';
		} else if (kind === 'start') startNote = '';
		else if (kind === 'issue') {
			issueRepo = arg;
			issueNote = '';
			issueStep = 'write';
		}
		else if (kind === 'comment') {
			target = arg;
			commentNote = '';
		} else if (kind === 'close') {
			target = arg;
			closeNote = '';
		} else if (kind === 'track') {
			target = arg;
			const i = st?.issues.find((x) => x.address === arg);
			trackName = i?.slug ?? '';
			trackType = st?.types[0]?.name ?? '';
			trackTask =
				`Work on the issue ${arg}: ${i?.title ?? ''}.` +
				(i?.description ? `\n\n${i.description}` : '');
			trackNote = '';
			trackHint = '';
			trackExisting = false;
			starting = false;
			showOthers = false;
			void nameTrack(arg);
			const offered = i && st ? (groupOf(st.groupings, i)?.with ?? []) : [];
			batched = Object.fromEntries(offered.map((a) => [a, true]));
		} else if (kind === 'follower') {
			followerLead = arg;
			followerRepo = '';
			followerType = st?.types[0]?.name ?? '';
			followerTask = `Follow ${arg} on its track. Introduce yourself to it on the bus, then do the work it hands you.`;
			followerExisting = false;
			followerNote = '';
		} else if (kind === 'issue-follower') {
			target = arg;
			issueFollower = '';
			issueFollowerNote = '';
		} else if (kind === 'block') {
			target = arg;
			blockOn = '';
			blockNote = '';
		} else if (kind === 'pass') {
			target = arg;
			passTo = '';
			passText = '';
			passExisting = false;
			passNote = '';
		} else if (kind === 'repo') {
			newRepo = correctedFrom = repoNote = '';
		} else if (kind === 'login') {
			target = arg;
			const l = st?.logins.find((x) => x.login === arg);
			lg = { login: l?.login ?? '', ssh_key: l?.ssh_key ?? '', name: l?.name ?? (st?.settings.find((s) => s.name === 'user_name')?.value as string ?? ''), email: l?.email ?? '', orgs: l?.orgs ?? (orgFor ? [orgFor] : []) };
			newOrg = '';
			addedOrgs = [];
			lgErrors = {};
			orgFor = '';
			loginNote = '';
		} else if (kind === 'org-login') {
			target = arg;
			orgPick = st?.logins.find((l) => l.orgs.some((o) => o.toLowerCase() === arg.toLowerCase()))?.login ?? '';
			loginNote = '';
		} else if (kind === 'action') {
			const [n, where] = arg.split('|');
			acting = st?.profiles.actions.find((x) => x.name === n) ?? null;
			actingAt = where;
			actionNote = '';
			actionTrack = `${n}-${new Date().toISOString().slice(0, 10)}`;
			actionTask = fillTask(acting?.task ?? '', where);
		} else if (kind === 'forget-repo') {
			target = arg;
			forgetNote = '';
		} else if (kind === 'part') {
			const [k, ev] = arg.split(':');
			partKind = k as EditableKind;
			partName = partDescription = partText = partNote = '';
			partEvent = (ev as Event) || 'agent_started';
			partEvery = String(EVERY_DEFAULT);
			actLabel = actTask = actProfile = '';
			actView = 'repo';
			attachPath = '';
		} else if (kind === 'part-edit') {
			const [k, n] = arg.split(':');
			partKind = k as EditableKind;
			partName = n;
			const found = partsOf(partKind).find((p) => p.name === n);
			partDescription = found?.description ?? '';
			const ins = st?.profiles.handlers.find((i) => i.name === n);
			partEvent = ins?.event ?? 'agent_started';
			partText = ins?.text ?? '';
			partEvery = String(ins?.every ?? EVERY_DEFAULT);
			const act = st?.profiles.actions.find((x) => x.name === n);
			actLabel = act?.label ?? '';
			actView = act?.view ?? 'repo';
			actTask = act?.task ?? '';
			actProfile = act?.profile ?? '';
			attachPath = st?.profiles.skill_groups.find((x) => x.name === n)?.folder ?? '';
			partNote = '';
		} else if (kind === 'respond') {
			responding = arg;
			respondNote = '';
		} else if (kind === 'pick') {
			picking = JSON.parse(arg);
			await tick();
			picked = pickChoices[0]?.name ?? '';
			pickNote = '';
			const own = picking?.index != null ? (pickTarget as { handlers?: ProfileHandler[] })?.handlers?.[picking.index] : undefined;
			adhocText = own && !sharedName(own) ? (own as { text: string }).text : '';
			adhocEvery = String((own && !sharedName(own) ? (own as { every?: number }).every : undefined) ?? EVERY_DEFAULT);
			pickMode = picking?.index != null || !pickChoices.length ? 'adhoc' : 'shared';
		} else if (kind === 'cleanup') {
			const r = await fetch('cleanup.json?s=' + encodeURIComponent(arg), { cache: 'no-store' });
			const p = await r.json();
			if (p.error) {
				page.note = p.error;
				return;
			}
			cleanup = p;
			cleanupNote = '';
		}
		await tick();
		opened[kind] = true;
		// Attaching starts by choosing the folder, in the FileBrowser opened over the dialog.
		if (kind === 'part' && partKind === 'attachment') {
			await tick();
			browsing = true;
		}
	}

	function close(kind: DialogKind): void {
		opened[kind] = false;
	}

	/** The issue's slug as its track, unless a track already has that name: then a distinctive one Haiku names. */
	async function nameTrack(issue: string): Promise<void> {
		naming = true;
		const out = await page.post('track-draft', { issue });
		naming = false;
		if (out.error || target !== issue) return;
		if (out.track) trackName = out.track;
		if (out.suggested) trackHint = `${out.slug} is already a track, so this name was suggested.`;
		else if (!out.track) trackHint = `${out.slug} is already a track. Name this one something else.`;
	}

	/** Start an agent on a new track in the issue's repo, holding the issue: the bus gives it to the slot in the same step. */
	async function startTrack(): Promise<false | void> {
		const issue = workedIssue!;
		const also = batchable.filter((i) => batched[i.address]).map((i) => i.address);
		starting = true;
		const out = await page.act({
			type: 'start',
			body: {
				type: trackType, track: trackName.trim(), task: trackTask, repo: issue.repo, issue: issue.address,
				...(also.length ? { also } : {}), ...(trackExisting ? { existing: true } : {})
			}
		});
		if (out.error) {
			starting = false;
			return void (trackNote = out.error), false;
		}
		close('track');
		if (out.held) page.held(out.held, `The start is held: ${out.reason}. ${issue.address} is already held by its slot.`);
		else page.go(sessionHash(out.session));
		if (followerTrouble(out)) page.note = followerTrouble(out);
	}

	/** Give the issue to a slot of its repo, then tell the slot over the bus, which brings it up if no agent is running. */
	async function passIssue(): Promise<false | void> {
		const issue = workedIssue!;
		const held = await page.act({ type: 'issue_assign', body: { issue: issue.address, to: passTo, ...(passExisting ? { existing: true } : {}) } });
		if (held.error) return void (passNote = held.error), false;
		const text = `You hold the issue ${issue.address} now: ${issue.title}.` + (passText.trim() ? `\n\n${passText.trim()}` : '');
		const sent = await page.act({ type: 'message', body: { to: passTo, text, about: issue.address } });
		if (sent.error) return void (passNote = `${passTo} holds it, but the message failed: ${sent.error}`), false;
		close('pass');
		page.note = followerTrouble(held);
	}

	/** Bring the repo's slot on the lead's track up as its follower: started, or an existing slot led when asked. */
	async function addFollower(): Promise<false | void> {
		const out = await page.act({
			type: 'follower', body: { lead: followerLead, repo: followerRepo, type: followerType, task: followerTask, ...(followerExisting ? { existing: true } : {}) }
		});
		if (out.error) return void (followerNote = out.error), false;
		close('follower');
		page.note = followerTrouble(out);
	}

	async function addIssueFollower(): Promise<false | void> {
		const out = await page.act({ type: 'issue_followers', body: { issue: target, repos: [...(workedIssue?.followers ?? []), issueFollower] } });
		if (out.error) return void (issueFollowerNote = out.error), false;
		close('issue-follower');
	}

	async function send(): Promise<false | void> {
		const out = await page.act({ type: 'message', body: { to, text } });
		if (out.error) return void (sendNote = out.error), false;
		text = '';
		close('send');
	}

	async function start(): Promise<false | void> {
		const out = await page.act({ type: 'start', body: { type, track: track.trim(), task, repo, leash, keep_open: keepOpen } });
		if (out.error) return void (startNote = out.error), false;
		task = '';
		track = '';
		close('start');
		page.go(sessionHash(out.session));
	}

	/** Write: Haiku drafts the title, type, and slug from the text, which stays the description as typed. Edit: open it. */
	async function openIssue(): Promise<false | void> {
		if (issueStep === 'write') {
			const out = await page.post('issue-draft', { text: description, repo: issueRepo });
			if (out.error) return void (issueNote = out.error), false;
			title = out.draft?.title ?? '';
			issueType = out.draft?.type ?? 'task';
			slug = out.draft?.slug ?? '';
			issueNote = out.draft ? '' : "Couldn't draft it. Fill in the title and slug.";
			issueStep = 'edit';
			return false;
		}
		const body = Object.fromEntries(
			Object.entries({ slug: slug.trim(), title, type: issueType, description, repo: issueRepo }).filter(([, v]) => v)
		);
		const out = await page.act({ type: 'issue_open', body });
		if (out.error) return void (issueNote = out.error), false;
		close('issue');
		slug = title = description = issueRepo = '';
		issueType = 'task';
		issueStep = 'write';
		page.go(issueHash(out.issue));
	}

	async function comment(): Promise<false | void> {
		const out = await page.act({ type: 'issue_comment', body: { issue: target, text: commentText } });
		if (out.error) return void (commentNote = out.error), false;
		commentText = '';
		close('comment');
	}

	async function blockIssue(): Promise<false | void> {
		const out = await page.act({ type: 'issue_block', body: { issue: target, on: blockOn } });
		if (out.error) return void (blockNote = out.error), false;
		close('block');
	}

	async function closeIssue(): Promise<false | void> {
		const out = await page.act({ type: 'issue_close', body: { issue: target, note: closeText } });
		if (out.error) return void (closeNote = out.error), false;
		closeText = '';
		close('close');
	}

	async function runCleanup(): Promise<false | void> {
		const steps = cleanup!.steps.filter((s) => s.ticked).map((s) => s.step);
		const out = await page.post('cleanup', { session: cleanup!.session, steps });
		if (out.error) return void (cleanupNote = out.error), false;
		close('cleanup');
		page.go('');
		await page.poll();
	}

	async function addRepo(): Promise<false | void> {
		const out = await page.act({ type: 'repo_add', body: { repo: newRepo } });
		if (out.error) return void (repoNote = out.error), false;
		close('repo');
		page.go(repoHash(out.repo.repo));
	}

	let forgetNote = $state('');

	let lg = $state<{ login: string; ssh_key: string; name: string; email: string; orgs: string[] }>({ login: '', ssh_key: '', name: '', email: '', orgs: [] });
	let newOrg = $state('');
	/** Orgs typed in while the dialog is open, listed even once switched off. */
	let addedOrgs = $state<string[]>([]);
	let lgErrors = $state<{ name?: string; email?: string }>({});
	const checkName = () => (lgErrors.name = fieldError(CommitName, lg.name) || undefined);
	const checkEmail = () => (lgErrors.email = fieldError(CommitEmail, lg.email) || undefined);
	/** gh's web sign-in as the server reports it: its one-time code while it waits, the login it got once done. */
	const signIn = $derived(st?.sign_in ?? null);
	const signInNote = $derived(
		!signIn ? '' : signIn.state === 'waiting' ? (signIn.code ? `Open ${signIn.url} and enter ${signIn.code}. This updates once you approve it there.` : 'Starting the sign-in…') : (signIn.text ?? '')
	);
	$effect(() => {
		if (signIn?.state === 'done' && signIn.login && lg.login === SIGN_IN) lg.login = signIn.login;
	});
	$effect(() => {
		if (!opened.login && untrack(() => signIn && signIn.state !== 'failed' && !known.has(signIn.login ?? '')))
			void page.post('act', { type: 'github_sign_in', body: { action: 'cancel' } });
	});
	/** Every org the bus keeps a repo of, and any a login already names, to switch on for this login. */
	const allOrgs = $derived([...new Set([...(st?.repos ?? []).map((r) => r.repo.split('/')[0]), ...(st?.logins ?? []).flatMap((l) => l.orgs), ...lg.orgs, ...addedOrgs])].sort((a, b) => a.localeCompare(b)));
	const ownerOf = (org: string) => st?.logins.find((l) => l.login !== target && l.orgs.some((o) => o.toLowerCase() === org.toLowerCase()))?.login;
	function setOrg(org: string, on: boolean) {
		lg.orgs = on ? [...lg.orgs, org] : lg.orgs.filter((o) => o !== org);
	}
	function addOrg() {
		const o = newOrg.trim();
		const known = allOrgs.find((x) => x.toLowerCase() === o.toLowerCase());
		if (o && !known) addedOrgs = [...addedOrgs, o];
		if (o && !lg.orgs.some((x) => x.toLowerCase() === o.toLowerCase())) lg.orgs = [...lg.orgs, known ?? o];
		newOrg = '';
	}
	let loginNote = $state('');
	let orgFor = '';
	let orgPick = $state('');
	const SIGN_IN = '+sign-in';
	const known = $derived(new Set(st?.logins.map((l) => l.login) ?? []));
	const lgReady = $derived(!!lg.login || !!target);
	const newKey = $derived(`~/.ssh/id_ed25519_github_${(lg.login === SIGN_IN ? '<login>' : lg.login || '<login>').toLowerCase()}`);
	const keyHint = $derived(lg.ssh_key
		? 'The bus uploads its public key to the login unless GitHub already has it; every push and fetch uses it.'
		: `The bus makes ${newKey} and uploads its public key to the login.`);

	async function saveLogin(): Promise<false | void> {
		checkName();
		checkEmail();
		if (lgErrors.name || lgErrors.email) return false;
		if (lg.login === SIGN_IN) {
			const started = await page.post('act', { type: 'github_sign_in', body: { action: 'start' } });
			loginNote = started.error ?? '';
			return void (await page.poll()), false;
		}
		const out = await page.post('act', { type: 'login_set', body: { ...lg, ssh_key: lg.ssh_key || null } });
		loginNote = out.error ?? '';
		if (out.error) return false;
		close('login');
		await page.poll();
	}

	async function saveOrgLogin(): Promise<false | void> {
		if (orgPick === SIGN_IN) {
			close('org-login');
			orgFor = target;
			return void page.open('login');
		}
		const out = await page.act({ type: 'org_login', body: { org: target, login: orgPick } });
		if (out.error) return void (loginNote = out.error), false;
		close('org-login');
		await page.poll();
	}

	let partKind = $state<EditableKind>('profile');
	let partName = $state('');
	let partDescription = $state('');
	let partEvent = $state<Event>('agent_started');
	let partText = $state('');
	/** A Reminder's turns between givings, as typed; checked by the Every Field Schema. */
	let partEvery = $state(String(EVERY_DEFAULT));
	const everyError = (typed: string) => fieldError(Every, Number(typed));
	let partNote = $state('');
	const partsOf = (k: EditableKind): { name: string; description: string }[] =>
		st ? ({ profile: st.profiles.profiles, handler: st.profiles.handlers, action: st.profiles.actions, attachment: st.profiles.skill_groups })[k] : [];
	const partError = $derived.by(() => {
		if (!partName) return '';
		const taken = partsOf(partKind).some((p) => p.name === partName);
		return fieldError(PartName, partName) || (taken ? `A ${PART_KINDS[partKind].label.toLowerCase()} named ${partName} exists. Choose another name.` : '');
	});

	async function newPart(): Promise<false | void> {
		const out = await page.act({ type: 'profile_save', body: { kind: partKind, name: partName, change: partChange() } });
		if (out.error) return void (partNote = out.error), false;
		close('part');
		page.go(partHash(partKind === 'attachment' ? 'skill_group' : partKind, partName));
	}

	let actLabel = $state('');
	let actView = $state<'repo' | 'slot' | 'issue'>('repo');
	let actTask = $state('');
	let actProfile = $state('');
	/** An attached folder's path, as chosen in the FileBrowser: written from ~. */
	let attachPath = $state('');
	/** Whether the FileBrowser is open, choosing the folder to attach. */
	let browsing = $state(false);
	/** The FileBrowser's backend: the folders in a folder under ~, from the bus. */
	async function listFolders(path: string): Promise<FileEntry[] | string> {
		const out = await page.post('act', { type: 'folders', body: { path } });
		return out.error ?? (out as { entries: FileEntry[] }).entries;
	}
	/** A chosen folder: its path, and for a new one a name from its folder's, which can still be changed before attaching. */
	function chosen({ paths }: { paths: string[] }): void {
		attachPath = paths[0];
		if (opened.part && !partName) partName = (paths[0].split('/').at(-1) ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
	}
	const partChange = () =>
		partKind === 'handler'
			? { description: partDescription, event: partEvent, text: partText, ...(partEvent === 'turn_ended' ? { every: Number(partEvery) } : {}) }
			: partKind === 'action'
				? { description: partDescription, label: actLabel, view: actView, task: actTask, profile: actProfile || null }
				: partKind === 'attachment'
					? { description: partDescription, path: attachPath }
					: { description: partDescription };

	async function editPart(): Promise<false | void> {
		const out = await page.act({ type: 'profile_save', body: { kind: partKind, name: partName, change: partChange() } });
		if (out.error) return void (partNote = out.error), false;
		close('part-edit');
	}

	/** What is being added to which resource: a skill group, skill, or handler (of one event) into a profile or group. */
	let picking = $state<{ kind: EditableKind; name: string; what: 'skill_group' | 'handler' | 'repo'; event: string; index: number | null } | null>(null);
	/** For a profile's handler: pick a shared one, or write one for this profile alone. */
	let pickMode = $state<'shared' | 'adhoc'>('shared');
	let adhocText = $state('');
	let adhocEvery = $state(String(EVERY_DEFAULT));
	let picked = $state('');
	let pickNote = $state('');
	const pickTarget = $derived.by(() => {
		if (!picking || !st) return null;
		return picking.kind === 'profile' ? st.profiles.profiles.find((p) => p.name === picking!.name)
			: st.profiles.actions.find((a) => a.name === picking!.name);
	});
	/** The resources of that kind not yet in it; for handlers, only those of the event. */
	const pickChoices = $derived.by((): { name: string; description: string }[] => {
		if (!picking || !st || !pickTarget) return [];
		const raw = (pickTarget as unknown as Record<string, unknown>)[field(picking.what)] ?? [];
		const entries = Array.isArray(raw) ? raw : Object.keys(raw as object);
		const has = entries.map((x) => (typeof x === 'string' ? x : sharedName(x as ProfileHandler)));
		const all = picking.what === 'repo' ? st.repos.map((r) => ({ name: r.repo, description: r.path }))
			: picking.what === 'skill_group' ? st.profiles.skill_groups.filter((g) => g.name !== 'base')
			: st.profiles.handlers.filter((i) => i.event === picking!.event);
		return all.filter((x) => !has.includes(x.name));
	});
	const pickedDesc = $derived(pickChoices.find((c) => c.name === picked)?.description ?? '');
	const field = (what: string) => (what === 'repo' ? 'repos' : what === 'skill_group' ? 'skills' : 'handlers');
	const whatLabel = (what: string) => (what === 'repo' ? 'Repo' : PART_KINDS[what as EditableKind | 'skill'].label);

	async function addPicked(): Promise<false | void> {
		if (!picking || !pickTarget) return false;
		const key = field(picking.what);
		if (picking.what === 'skill_group') {
			const skills = (pickTarget as { skills: Record<string, unknown> }).skills;
			const out = await page.act({ type: 'profile_save', body: { kind: picking.kind, name: picking.name, change: { skills: { ...skills, [picked]: 'all' } } } });
			if (out.error) return void (pickNote = out.error), false;
			return close('pick');
		}
		const now = (pickTarget as unknown as Record<string, unknown[]>)[key];
		let next: unknown[] = [...now, picking.what === 'handler' ? { handler: picked } : picked];
		if (picking.what === 'handler' && pickMode === 'adhoc') {
			const own = { event: picking.event, text: adhocText, ...(picking.event === 'turn_ended' ? { every: Number(adhocEvery) } : {}) };
			next = picking.index != null ? now.map((x, k) => (k === picking!.index ? own : x)) : [...now, own];
		}
		const out = await page.act({ type: 'profile_save', body: { kind: picking.kind, name: picking.name, change: { [key]: next } } });
		if (out.error) return void (pickNote = out.error), false;
		close('pick');
	}

	/** Send the user's comment on the plan to the agent asking, about its issue. */
	async function sendResponse(): Promise<boolean> {
		if (!response.trim()) return true;
		const out = await page.act({ type: 'message', body: { to: respondTo!.slot, text: response, about: respondTo!.ask?.about ?? undefined } });
		if (out.error) return void (respondNote = out.error), false;
		response = '';
		return true;
	}

	async function respond(): Promise<false | void> {
		if (!(await sendResponse())) return false;
	}

	/** Approve the plan, sending any comment written first. */
	async function approve() {
		if (!respondPlan || !(await sendResponse())) return;
		const out = await page.act({ type: 'issue_plan', body: { issue: respondPlan.issue.address, link: respondPlan.plan.link, approved: true } });
		if (out.error) return void (respondNote = out.error), false;
		close('respond');
	}

	let acting = $state<Action | null>(null);
	let actingAt = $state('');
	let actionTrack = $state('');
	let actionTask = $state('');
	let actionNote = $state('');
	const actionRepo = $derived(actingAt.split('@')[0].split('#')[0]);
	const actionTrackError = $derived(trackError(actionTrack, actionRepo));
	/** The action's task with the view's variables filled in: the repo, and the slot or issue it was pressed on. */
	function fillTask(task: string, where: string): string {
		const repo = where.split('@')[0].split('#')[0];
		const user = (st?.settings.find((x) => x.name === 'user_name')?.value as string) || 'the user';
		const vars: Record<string, string> = { repo, user, slot: where.includes('@') ? where : '', track: where.split('@')[1] ?? '', issue: where.includes('#') ? where : '' };
		return task.replace(/\{\{(\w+)\}\}/g, (m, k) => vars[k] ?? m);
	}

	/** Start an agent told the task, with the action's profile on top of the repo's, holding the issue it was pressed on or a new one. */
	async function startAction(): Promise<false | void> {
		const a = acting!;
		const slug = actionTrack.trim();
		let issue = actingAt.includes('#') ? actingAt : `${actionRepo}#${slug}`;
		if (!actingAt.includes('#')) {
			const opened = await page.act({ type: 'issue_open', body: { slug, title: `${a.label} ${actingAt}`, repo: actionRepo } });
			if (opened.error) return void (actionNote = opened.error), false;
			issue = opened.issue;
		}
		const out = await page.act({ type: 'start', body: { type: 'free', track: slug, task: actionTask, repo: actionRepo, issue, ...(a.profile ? { profile: a.profile } : {}) } });
		if (out.error) return void (actionNote = out.error), false;
		close('action');
		if (out.held) page.held(out.held, `The start is held: ${out.reason}.`);
		else page.go(sessionHash(out.session));
	}

	async function forgetRepo(): Promise<false | void> {
		const out = await page.act({ type: 'repo_forget', body: { repo: target } });
		if (out.error) return void (forgetNote = out.error), false;
		close('forget-repo');
		page.go('#repos');
	}

</script>

{#snippet fateList(fates: Fate[], lead: string, testid: string)}
	<div class="content-stack" style="gap: var(--space-2)" data-test={testid}>
		{#each fates as f (f.repo)}
			<div class="row-line" data-fate={f.kind} data-fate-repo={f.repo}><span class="mono">{f.slot}</span></div>
			<span class="sd-field-hint" class:sd-field-error={!fateOk(f, true)}>{fateText(f, lead)}</span>
		{/each}
	</div>
{/snippet}

{#snippet batchItem(i: { address: string; slug: string; title: string })}
	<div class="content-stack" style="gap: var(--space-1)" data-batch={i.address}>
		<Switch label="{i.slug}: {i.title}" bind:checked={() => !!batched[i.address], (v) => (batched[i.address] = v)} />
	</div>
{/snippet}

<Dialog id="send-dialog" form="send" title="Message a slot" sub="It reaches whichever agent drives the slot; a slot with no agent is brought back up."
	action="Send" note={sendNote} bind:open={opened.send} onsubmit={send}>
	<div class="sd-field">
		<label class="sd-field-label" for="to">To</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select sd-input-mono" id="to" bind:value={to}>
			{#each live as a (a)}<option value={a}>{a}</option>{/each}
		</select><Icon name="chevron-down" />
		</div>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="text">Message</label>
		<textarea class="sd-input sd-textarea" id="text" rows="4" required bind:value={text}></textarea>
	</div>
</Dialog>

<Dialog id="start-dialog" form="start" title="Start agent" sub="It drives the repo's slot on the track: its own worktree, on a branch named for the track."
	icon="terminal" action="Start agent" disabled={!!startTrackError} note={startNote} bind:open={opened.start} onsubmit={start}>
	<Field label="Track" id="track" mono required placeholder="web/login" autocapitalize="off" autocomplete="off" spellcheck="false"
		error={startTrackError || undefined} hint="A git branch name. Agents in several repos share a track by naming the same one." bind:value={track} />
	<div class="sd-field">
		<label class="sd-field-label" for="repo">Repo</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select sd-input-mono" id="repo" required bind:value={repo}>
			<option value="">Choose a repo</option>
			{#each st?.repos ?? [] as r (r.repo)}<option>{r.repo}</option>{/each}
		</select><Icon name="chevron-down" />
		</div>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="type">Agent type</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select" id="type" bind:value={type}>
			{#each st?.types ?? [] as t (t.name)}<option value={t.name}>{t.name}</option>{/each}
		</select><Icon name="chevron-down" />
		</div>
		<span class="sd-field-hint" id="type-desc">{typeDesc}</span>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="task">Task</label>
		<textarea class="sd-input sd-textarea" id="task" rows="4" required bind:value={task}></textarea>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="leash">Leash</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select" id="leash" bind:value={leash}>
			<option value="gated">Gated: asks you before building and before landing</option>
			<option value="free">Free: builds and lands without asking first</option>
		</select><Icon name="chevron-down" />
		</div>
	</div>
	<Switch label="Keep it open after its work lands" bind:checked={keepOpen} />
</Dialog>

<Dialog id="issue-dialog" form="issue" title="Open issue"
	sub={issueStep === 'write' ? 'Say what it is. A title, type, and slug are drafted for you to edit.' : "Check the draft. It goes last in its repo's order."}
	icon="plus" action={issueStep === 'write' ? 'Draft issue' : 'Open issue'}
	disabled={(issueStep === 'edit' && (!!slugError || !!titleError))} note={issueNote} bind:open={opened.issue} onsubmit={openIssue}>
	<div class="sd-field">
		<label class="sd-field-label" for="issue-repo">Repo</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select sd-input-mono" id="issue-repo" required bind:value={issueRepo}>
			<option value="">Choose a repo</option>
			{#each st?.repos ?? [] as r (r.repo)}<option>{r.repo}</option>{/each}
		</select><Icon name="chevron-down" />
		</div>
	</div>
	{#if issueStep === 'edit'}
		<Field label="Title" id="issue-title" required error={titleError || undefined} bind:value={title} />
		<div class="sd-field">
			<label class="sd-field-label" for="issue-type">Type</label>
			<div class="sd-select-wrap">
		<select class="sd-input sd-select" id="issue-type" bind:value={issueType}>
				{#each ISSUE_TYPES as t (t)}<option value={t}>{t[0].toUpperCase() + t.slice(1)}</option>{/each}
			</select><Icon name="chevron-down" />
		</div>
		</div>
		<Field label="Slug" id="issue-slug" mono required autocapitalize="off" autocomplete="off" spellcheck="false"
			error={slugError || undefined} hint="{issueRepo || 'org/repo'}#{slug || 'slug'}" bind:value={slug} />
	{/if}
	<div class="sd-field">
		<label class="sd-field-label" for="issue-description">{issueStep === 'write' ? 'What is it?' : 'Description'}</label>
		<textarea class="sd-input sd-textarea" id="issue-description" rows={issueStep === 'write' ? 6 : 4} required bind:value={description}
			placeholder={issueStep === 'write' ? 'The login page loops back to itself after SSO on Safari.' : undefined}></textarea>
	</div>
</Dialog>

<Dialog id="track-dialog" form="issue-track" title="Start track" sub="A new agent on its own track in {workedIssue?.repo ?? 'the repo'}, holding {target}."
	icon="terminal" action={naming ? 'Naming…' : 'Start track'} disabled={naming || !!issueTrackError} note={trackNote} bind:open={opened.track} onsubmit={startTrack}>
	<Field label="Track" id="track-name" mono required autocapitalize="off" autocomplete="off" spellcheck="false"
		error={starting ? undefined : issueTrackError || (trackRepos.length ? `${trackName.trim()} is already a track in ${trackRepos.join(', ')}; starting here joins it.` : undefined)}
		hint={trackHint || `${workedIssue?.repo ?? 'org/repo'}@${trackName || 'track'}`} bind:value={trackName} />
	<div class="sd-field">
		<label class="sd-field-label" for="track-type">Agent type</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select" id="track-type" bind:value={trackType}>
			{#each st?.types ?? [] as t (t.name)}<option value={t.name}>{t.name}</option>{/each}
		</select><Icon name="chevron-down" />
		</div>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="track-task">Task</label>
		<textarea class="sd-input sd-textarea" id="track-task" rows="6" required bind:value={trackTask}></textarea>
	</div>
	{#if batchable.length}
		<div class="sd-field" data-test="track-batch">
			<span class="sd-field-label">Do together</span>
			{#if suggested.length}
				<span class="sd-field-hint">{group?.why} The agent holds each one left on, working it in the same branch.</span>
			{:else if !repoGrouping}
				<span class="sd-field-hint">This repo's issues are not grouped yet: Group issues on the Issues page to find the ones to do together.</span>
			{:else if !repoGrouping.weighed.includes(target)}
				<span class="sd-field-hint">This issue is newer than the last grouping, {ago(repoGrouping.at)}: Group issues again to weigh it.</span>
			{:else}
				<span class="sd-field-hint">No other issue shares this one's context, as grouped {ago(repoGrouping.at)}.</span>
			{/if}
			<div class="content-stack" style="gap: var(--space-2)">
				{#each suggested as i (i.address)}{@render batchItem(i)}{/each}
				{#if unsuggested.length}
					<div><Button variant="quiet" size="sm" icon={showOthers ? 'chevron-up' : 'chevron-down'} data-test="track-others" onclick={() => (showOthers = !showOthers)}>
						{showOthers ? 'Hide' : 'Show'} {unsuggested.length} other {unsuggested.length === 1 ? 'issue' : 'issues'}
					</Button></div>
					{#if showOthers}{#each unsuggested as i (i.address)}{@render batchItem(i)}{/each}{/if}
				{/if}
			</div>
		</div>
	{/if}
	{#if trackFates.length}
		<div class="sd-field">
			<span class="sd-field-label">Follower repos</span>
			{@render fateList(trackFates, `${workedIssue?.repo}@${trackName.trim()}`, 'track-fates')}
		</div>
		{#if trackExistingAny(trackFates)}<Switch label="Make existing slots followers" bind:checked={trackExisting} />{/if}
	{/if}
</Dialog>

<Dialog id="pass-dialog" form="issue-pass" title="Pass to slot" sub="Give {target} to a slot of {workedIssue?.repo ?? 'its repo'} and tell it over the bus."
	action="Pass issue" disabled={!passTo} note={passNote} bind:open={opened.pass} onsubmit={passIssue}>
	{#if compatible.length}
		<div class="sd-field">
			<span class="sd-field-label" id="pass-to-label">Slot</span>
			<div class="content-stack" style="gap: var(--space-2)" role="radiogroup" aria-labelledby="pass-to-label">
				{#each compatible as c (c.slot)}
					<label class="check"><input type="radio" name="pass-to" value={c.slot} data-slot={c.slot} bind:group={passTo} /><span class="mono">{c.slot}</span><span class="body-sm sub">{c.state}</span></label>
				{/each}
			</div>
			<span class="sd-field-hint">A slot with no agent running is brought back up by the message.</span>
		</div>
		<div class="sd-field">
			<label class="sd-field-label" for="pass-text">Note</label>
			<textarea class="sd-input sd-textarea" id="pass-text" rows="3" placeholder="Anything it should know." bind:value={passText}></textarea>
		</div>
		{#if passFates.length}
			<div class="sd-field">
				<span class="sd-field-label">Follower repos</span>
				{@render fateList(passFates, passTo, 'pass-fates')}
			</div>
			{#if trackExistingAny(passFates)}<Switch label="Make existing slots followers" bind:checked={passExisting} />{/if}
		{/if}
	{:else}
		<p class="body sub" data-test="no-slots">No slot of {workedIssue?.repo ?? 'its repo'} yet. Start a track for it instead.</p>
	{/if}
</Dialog>

<Dialog id="follower-dialog" form="add-follower" title="Add follower repo" sub="The repo's slot on {followerLead.split('@')[1] ?? 'the track'}, led by {followerLead}."
	icon="plus" action="Add follower" disabled={!followerRepo || blocking(followerFates, followerExisting).length > 0} note={followerNote} bind:open={opened.follower} onsubmit={addFollower}>
	<div class="sd-field">
		<label class="sd-field-label" for="follower-repo">Repo</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select sd-input-mono" id="follower-repo" required bind:value={followerRepo}>
			<option value="">Choose a repo</option>
			{#each followerChoices as r (r)}<option>{r}</option>{/each}
		</select><Icon name="chevron-down" />
		</div>
	</div>
	{#if followerFates.length}
		{@render fateList(followerFates, followerLead, 'follower-fate')}
		{#if trackExistingAny(followerFates)}<Switch label="Make the existing slot the follower" bind:checked={followerExisting} />{/if}
	{/if}
	{#if followerFates[0]?.kind === 'new'}
		<div class="sd-field">
			<label class="sd-field-label" for="follower-type">Agent type</label>
			<div class="sd-select-wrap">
			<select class="sd-input sd-select" id="follower-type" bind:value={followerType}>
				{#each st?.types ?? [] as t (t.name)}<option value={t.name}>{t.name}</option>{/each}
			</select><Icon name="chevron-down" />
			</div>
		</div>
		<div class="sd-field">
			<label class="sd-field-label" for="follower-task">Task</label>
			<textarea class="sd-input sd-textarea" id="follower-task" rows="4" required bind:value={followerTask}></textarea>
		</div>
	{/if}
</Dialog>

<Dialog id="issue-follower-dialog" form="issue-follower" title="Add follower repo" sub="When {target} is started or passed, this repo's slot on that track follows its holder." icon="plus"
	action="Add follower repo" size="sm" disabled={!issueFollower} note={issueFollowerNote} bind:open={opened['issue-follower']} onsubmit={addIssueFollower}>
	<div class="sd-field">
		<label class="sd-field-label" for="issue-follower-repo">Repo</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select sd-input-mono" id="issue-follower-repo" required bind:value={issueFollower}>
			<option value="">Choose a repo</option>
			{#each issueFollowerChoices as r (r)}<option>{r}</option>{/each}
		</select><Icon name="chevron-down" />
		</div>
	</div>
</Dialog>

<Dialog id="block-dialog" form="issue-block" title="Add dependency" sub="{target} waits until the issue chosen lands." icon="link"
	action="Add dependency" size="sm" disabled={!blockOn} note={blockNote} bind:open={opened.block} onsubmit={blockIssue}>
	<div class="sd-field">
		<label class="sd-field-label" for="block-on">Waits on</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select sd-input-mono" id="block-on" required bind:value={blockOn}>
			<option value="">Choose an issue</option>
			{#each blockable as b (b.address)}<option value={b.address}>{b.address}</option>{/each}
		</select><Icon name="chevron-down" />
		</div>
		<span class="sd-field-hint">Any issue in any repo. One that already waits on this one is refused.</span>
	</div>
</Dialog>

<Dialog id="comment-dialog" form="comment" title="Comment" sub={target} icon="pencil" action="Comment" size="sm"
	note={commentNote} bind:open={opened.comment} onsubmit={comment}>
	<div class="sd-field">
		<label class="sd-field-label" for="comment-text">Comment</label>
		<textarea class="sd-input sd-textarea" id="comment-text" rows="4" required bind:value={commentText}></textarea>
	</div>
</Dialog>

<Dialog id="close-dialog" form="close" title="Close issue" sub={target} icon="check" action="Close issue" size="sm"
	note={closeNote} bind:open={opened.close} onsubmit={closeIssue}>
	<div class="sd-field">
		<label class="sd-field-label" for="close-text">What was done</label>
		<textarea class="sd-input sd-textarea" id="close-text" rows="3" required placeholder="Fixed in 4441b75." bind:value={closeText}></textarea>
	</div>
</Dialog>

<Dialog id="cleanup-dialog" form="cleanup" title="Clean up {cleanup?.label ?? ''}" sub="Steps run in this order. Forget tells every slot it messaged, then removes it and its messages."
	icon="trash-2" action="Clean up" danger note={cleanupNote} bind:open={opened.cleanup} onsubmit={runCleanup}>
	<div id="cleanup-steps" class="content-stack" style="gap: var(--space-2)">
		{#each cleanup?.steps ?? [] as s (s.step)}
			<label class="check"><input type="checkbox" id="step-{s.step}" data-step={s.step} bind:checked={s.ticked} />{s.label}</label>
		{/each}
	</div>
	<div id="cleanup-warnings" class="body-sm">
		{#if cleanup && cleanup.stage && !cleanup.landed}
			<div data-test="not-landed"><b>Its work has not landed</b>: its stage is <span class="mono">{cleanup.stage}</span>, so the worktree and branch are left unticked.</div>
		{/if}
		{#if cleanup?.changes.length}
			<div data-test="changes"><b>Uncommitted changes in its worktree</b>, lost if the worktree is deleted:<pre>{cleanup.changes.join('\n')}</pre></div>
		{/if}
		{#if cleanup?.unpushed.length}
			<div data-test="unpushed"><b>Commits on no remote</b>, lost if the branch is deleted:<pre>{cleanup.unpushed.join('\n')}</pre></div>
		{/if}
	</div>
</Dialog>

<Dialog id="repo-dialog" form="add-repo" title="Add repo" sub="Keeps the clone at its place under repos, or clones it from GitHub there first."
	action="Add repo" disabled={!isRepo(newRepo) || !!keptAlready} note={repoNote} bind:open={opened.repo} onsubmit={addRepo}>
	<Field label="Repo" id="new-repo" mono required placeholder="org/repo or a GitHub URL" autocapitalize="off" autocomplete="off" spellcheck="false"
		error={repoError || undefined} hint={correctedFrom ? `Corrected from ${correctedFrom}.` : 'org/repo, or any GitHub URL to the repo or a page in it.'}
		bind:value={() => newRepo, typeRepo} />
</Dialog>

<Dialog id="action-dialog" form="action-form" title="{acting?.label ?? ''} {actingAt}" sub={acting?.description || undefined}
	icon={Play} action="Start" disabled={!!actionTrackError || !actionTask.trim()} note={actionNote} bind:open={opened.action} onsubmit={startAction}>
	<Field label="Track" id="action-track" mono required autocapitalize="off" autocomplete="off" spellcheck="false"
		error={actionTrackError || undefined} hint={actingAt.includes('#') ? 'Its branch; the agent takes this issue.' : "Its branch, and the slug of the issue opened for the work."} bind:value={actionTrack} />
	<div class="sd-field">
		<label class="sd-field-label" for="action-task">Task</label>
		<textarea class="sd-input sd-textarea" id="action-task" rows="5" required bind:value={actionTask}></textarea>
	</div>
</Dialog>

{#snippet actionFields(p: string)}
	<Field label="Button label" id="{p}-label" placeholder="Release" bind:value={actLabel} />
	<div class="sd-field">
		<label class="sd-field-label" for="{p}-view">Shows on</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select" id="{p}-view" bind:value={actView}>
			{#each Object.entries(ACTION_VIEWS) as [k, v] (k)}<option value={k}>{v.label}</option>{/each}
		</select><Icon name="chevron-down" />
		</div>
		<p class="sd-field-hint">Of the repos it is turned on for, on its own view.</p>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="{p}-task-text">Task</label>
		<textarea class="sd-input sd-textarea" id="{p}-task-text" rows="5" bind:value={actTask}></textarea>
		<p class="sd-field-hint">What its agent is told to do. Variables: {ACTION_VIEWS[actView].variables.map((v) => `{{${v}}}`).join(', ')}.</p>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="{p}-profile">Profile</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select sd-input-mono" id="{p}-profile" bind:value={actProfile}>
			<option value="">None: the repo's alone</option>
			{#each (st?.profiles.profiles ?? []).filter((p) => !p.base) as p (p.name)}<option value={p.name}>{p.name}</option>{/each}
		</select><Icon name="chevron-down" />
		</div>
		<p class="sd-field-hint">Its skills and handlers, after the repo's profiles.</p>
	</div>
{/snippet}

<Dialog id="forget-repo-dialog" form="forget-repo-form" title="Forget {target}" sub="The bus stops keeping it: agents can no longer start in it. Its clone, branches, and worktrees stay on disk."
	action="Forget repo" danger size="sm" note={forgetNote} bind:open={opened['forget-repo']} onsubmit={forgetRepo}>
	<p class="body-sm sub">Add it again at any time.</p>
</Dialog>

<Dialog id="part-dialog" form="new-part" title={partKind === 'attachment' ? 'Attach a folder' : `New ${PART_KINDS[partKind].label.toLowerCase()}`}
	sub={partKind === 'attachment' ? 'Its skills show under Skills as one source, used where they are, never copied.' : 'Saved on the bus; fill in the rest on its own page next.'}
	icon="plus" action={partKind === 'attachment' ? 'Attach' : 'Create'} disabled={!partName || !!partError || (partKind === 'attachment' && !attachPath.trim()) || (partKind === 'handler' && ((partEvent === 'turn_ended' && !!everyError(partEvery)) || !!variablesError(partEvent, partText)))} note={partNote} bind:open={opened.part} onsubmit={newPart}>
	<Field label="Name" id="part-name" mono required placeholder={partKind === 'attachment' ? 'my-skills' : 'web-app'} autocapitalize="off" autocomplete="off" spellcheck="false"
		error={partError || undefined} hint="Lowercase words joined by hyphens; it cannot change later." bind:value={partName} />
	<Field label="Description" id="part-description" placeholder="What it is for" bind:value={partDescription} />
	{#if partKind === 'handler'}{@render handlerFields()}{/if}
	{#if partKind === 'action'}{@render actionFields('action')}{/if}
	{#if partKind === 'attachment'}{@render attachFields('attach-path')}{/if}
</Dialog>

{#snippet attachFields(id: string)}
	<div class="sd-field">
		<span class="sd-field-label" id="{id}-label">Folder</span>
		<div class="row-line"><span class="mono" {id} aria-labelledby="{id}-label">{attachPath || 'None chosen yet'}</span>
			<Button variant="secondary" size="sm" icon="folder" onclick={() => (browsing = true)}>{attachPath ? 'Choose another' : 'Choose a folder'}</Button></div>
		<p class="sd-field-hint">One skill, a folder of skills, or a repo with a skills/ folder. Under your home folder.</p>
	</div>
{/snippet}

<FileBrowser bind:open={browsing} mode="folder" root="~" rootLabel="Home" path={attachPath || '~'} filter
	description="Open the folder of skills, then choose it, or select one inside it." list={listFolders} onselect={chosen} />

{#snippet everyField(id: string, value: string, set: (v: string) => void)}
	<Field label="Every how many turns" {id} type="number" inputmode="numeric" min="1" max="100" error={everyError(value) || undefined}
		hint="Given after every this many turns the agent finishes, in a quiet Message it hears of on its next turn." bind:value={() => value, set} />
{/snippet}

{#snippet variablesNote(event: Event, text: string)}
	{#if variablesError(event, text)}<p class="sd-field-error">{variablesError(event, text)}</p>
	{:else}<p class="sd-field-hint">Variables: {Object.keys(variablesOf(event)).map((k) => `{{${k}}}`).join(', ')}.</p>{/if}
{/snippet}

{#snippet handlerFields()}
	<div class="sd-field">
		<label class="sd-field-label" for="part-event">Handles the event</label>
		<div class="sd-select-wrap">
			<select class="sd-input sd-select sd-input-mono" id="part-event" bind:value={partEvent}>
				{#each Object.keys(EVENTS) as k (k)}<option value={k}>{k}</option>{/each}
			</select><Icon name="chevron-down" />
		</div>
		<p class="sd-field-hint">{EVENTS[partEvent].when} {EVENTS[partEvent].how}</p>
	</div>
	{#if partEvent === 'turn_ended'}{@render everyField('part-every', partEvery, (v) => (partEvery = v))}{/if}
	<div class="sd-field">
		<label class="sd-field-label" for="part-text">What the agent is told</label>
		<textarea class="sd-input sd-textarea" id="part-text" rows="6" placeholder="What the agent is told" aria-invalid={variablesError(partEvent, partText) ? 'true' : undefined} bind:value={partText}></textarea>
		{@render variablesNote(partEvent, partText)}
	</div>
{/snippet}

<Dialog id="part-edit-dialog" form="edit-part" title="Edit {partName}" sub="{PART_KINDS[partKind].label}; its name stays. Agents get the change from their next start or event."
	icon="pencil" action="Save" note={partNote} bind:open={opened['part-edit']} onsubmit={editPart}>
	<Field label="Description" id="edit-part-description" placeholder="What it is for" bind:value={partDescription} />
	{#if partKind === 'handler'}{@render handlerFields()}{/if}
	{#if partKind === 'action'}{@render actionFields('edit-action')}{/if}
	{#if partKind === 'attachment'}{@render attachFields('edit-attach-path')}{/if}
</Dialog>

<Dialog id="pick-dialog" form="pick-part"
	title={picking?.what === 'handler' ? `${picking.index != null ? 'Edit' : 'Add'} a handler of ${picking.event}` : `Add ${picking ? whatLabel(picking.what).toLowerCase() : ''} to ${picking?.name ?? ''}`}
	sub={picking?.what === 'handler' ? `${EVENTS[picking.event as Event].when} ${EVENTS[picking.event as Event].how}` : picking?.what === 'repo' ? 'Its button shows on this repo from now on.' : 'Pick one that exists; make new ones on the Skills view.'}
	icon="plus" action={picking?.index != null ? 'Save' : 'Add'} disabled={pickMode === 'adhoc' && picking?.what === 'handler' ? !adhocText.trim() || (picking.event === 'turn_ended' && !!everyError(adhocEvery)) || !!variablesError(picking.event as Event, adhocText) : !picked} note={pickNote} bind:open={opened.pick} onsubmit={addPicked}>
	{#if picking?.what === 'handler' && picking.index == null}
		<div id="pick-mode"><Tabs items={[{ id: 'shared', label: 'Shared handler' }, { id: 'adhoc', label: 'Ad hoc, for this profile' }]} bind:value={pickMode} label="Which kind" /></div>
	{/if}
	{#if picking?.what === 'handler' && pickMode === 'adhoc'}
		<div class="sd-field">
			<label class="sd-field-label" for="adhoc-text">What the agent is told</label>
			<textarea class="sd-input sd-textarea" id="adhoc-text" rows="6" placeholder="Written for {picking.name} alone; it has no name and no other profile sees it." bind:value={adhocText}></textarea>
			{@render variablesNote(picking.event as Event, adhocText)}
			<p class="sd-field-hint">To use the same words in another profile, make it a shared handler on the Events tab instead.</p>
		</div>
		{#if picking.event === 'turn_ended'}{@render everyField('adhoc-every', adhocEvery, (v) => (adhocEvery = v))}{/if}
	{:else if pickChoices.length}
		<div class="sd-field">
			<label class="sd-field-label" for="pick-choice">{picking ? whatLabel(picking.what) : ''}</label>
			<div class="sd-select-wrap">
				<select class="sd-input sd-select sd-input-mono" id="pick-choice" bind:value={picked}>
					{#each pickChoices as c (c.name)}<option value={c.name}>{c.name}</option>{/each}
				</select><Icon name="chevron-down" />
			</div>
			<p class="sd-field-hint clamp">{pickedDesc}</p>
		</div>
	{:else}
		<p class="body-sm sub" data-test="nothing-to-pick">Every one is already in it, or none exist yet. Make one on the Skills view.</p>
	{/if}
</Dialog>

<Dialog id="respond-dialog" form="respond" title="Respond to the plan" sub={respondTo?.slot ? `From ${respondTo.slot}` : undefined}
	action="Send comment" disabled={!response.trim()} note={respondNote} bind:open={opened.respond} onsubmit={respond}>
	{#if respondPlan}
		<p class="body-sm" data-test="respond-plan"><a href={respondPlan.plan.link} target="_blank" rel="noopener" data-plan-link>{respondPlan.plan.name}</a> · {respondPlan.issue.address}</p>
	{/if}
	{#if respondTo?.ask}<p class="body-sm sub" data-test="respond-ask">{respondTo.ask.text}</p>{/if}
	<div class="sd-field">
		<label class="sd-field-label" for="response">Comment</label>
		<textarea class="sd-input sd-textarea" id="response" rows="4" placeholder="What to change, or a note to go with your approval" bind:value={response}></textarea>
	</div>
	{#snippet extra()}
		{#if respondPlan && !respondPlan.plan.approved_at}<Button variant="secondary" data-respond-approve onclick={approve} icon={CircleCheck}>Approve plan</Button>{/if}
	{/snippet}
</Dialog>

<Dialog id="login-dialog" form="login-form" title={target ? `Edit ${target}` : 'Add login'} sub="The bus makes or uploads its key, checks it, then writes it into every repo of its orgs that it keeps, shared by all their worktrees."
	action="Save login" disabled={!lgReady} note={loginNote} bind:open={opened.login} onsubmit={saveLogin}>
	{#snippet extra()}{#if target}<Button variant="danger" icon="trash-2" data-delete-login={target} onclick={() => page.act({ type: 'login_remove', body: { login: target } }).then(() => close('login'))}>Delete</Button>{/if}{/snippet}
	{#if !target}
		<div class="sd-field">
			<label class="sd-field-label" for="login-pick">GitHub login</label>
			<div class="sd-select-wrap">
			<select class="sd-input sd-select sd-input-mono" id="login-pick" required aria-describedby="login-pick-note" bind:value={lg.login}>
				<option value="">Choose a login</option>
				{#each (st?.gh_accounts ?? []).filter((g) => !known.has(g)) as g (g)}<option value={g}>{g}</option>{/each}
				<option value={SIGN_IN}>Sign in to GitHub…</option>
			</select><Icon name="chevron-down" />
			</div>
			<div class="sd-field-hint" id="login-pick-note">{lg.login === SIGN_IN ? 'Saving opens GitHub with a one-time code; once you approve, the bus shows the login it got and asks you to confirm it.' : 'One gh is already signed in as, or sign in to another.'}</div>
		</div>
	{/if}
	<div class="sd-field">
		<label class="sd-field-label" for="login-key">SSH key</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select sd-input-mono" id="login-key" aria-describedby="login-key-note" bind:value={lg.ssh_key}>
			<option value="">Make a new key</option>
			{#each st?.ssh_keys ?? [] as k (k)}<option value={k}>{k}</option>{/each}
		</select><Icon name="chevron-down" />
		</div>
		<div class="sd-field-hint" id="login-key-note">{keyHint}</div>
	</div>
	<Field label="Commit name" id="login-name" autocomplete="off" bind:value={lg.name} error={lgErrors.name} onblur={checkName} />
	<Field label="Commit email" id="login-email" type="email" placeholder="you@example.com" autocapitalize="off" autocomplete="off" spellcheck="false"
		bind:value={lg.email} error={lgErrors.email} onblur={checkEmail} />
	<div class="sd-field" role="group" aria-labelledby="login-orgs-label">
		<span class="sd-field-label" id="login-orgs-label">Orgs</span>
		{#each allOrgs as o (o)}
			{@const other = ownerOf(o)}
			<Switch checked={lg.orgs.includes(o)} label={other ? `${o} (moves from ${other})` : o} onchange={(on) => setOrg(o, on)} />
		{/each}
		<div class="row-line">
			<Field id="login-new-org" mono autocapitalize="off" autocomplete="off" spellcheck="false" placeholder="Another org" bind:value={newOrg}
				onkeydown={(e) => e.key === 'Enter' && (e.preventDefault(), addOrg())} />
			<Button variant="secondary" size="sm" icon="plus" disabled={!newOrg.trim()} onclick={addOrg}>Add</Button>
		</div>
		<div class="sd-field-hint">Every repo of these orgs the bus keeps commits and pushes as this login.</div>
	</div>
	{#if signInNote}<p class="sd-field-hint" role="status" data-test="sign-in-note">{signInNote}</p>{/if}
</Dialog>

<Dialog id="org-login-dialog" form="org-login-form" title="Login for {target}" sub="Every repo of {target} the bus keeps commits and pushes as this login, with its key and identity."
	action="Save" size="sm" disabled={!orgPick} note={loginNote} bind:open={opened['org-login']} onsubmit={saveOrgLogin}>
	<div class="sd-field">
		<label class="sd-field-label" for="org-login-pick">GitHub login</label>
		<div class="sd-select-wrap">
		<select class="sd-input sd-select sd-input-mono" id="org-login-pick" required bind:value={orgPick}>
			<option value="">Choose a login</option>
			{#each st?.logins ?? [] as l (l.login)}<option value={l.login}>{l.login} ({l.email})</option>{/each}
			<option value={SIGN_IN}>Add a login…</option>
		</select><Icon name="chevron-down" />
		</div>
	</div>
</Dialog>
