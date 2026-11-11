<script lang="ts">
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import Checklist from '#lib/service-dark/components/Checklist.svelte';
	import Field from '#lib/service-dark/components/Field.svelte';
	import Icon from '#lib/service-dark/components/Icon.svelte';
	import SaveBar from '#lib/service-dark/components/SaveBar.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { ACTION_VIEWS, EVENTS, everyText, onFor, partHash, type Event, type KeptProfile, type Profile, type ProfileAction, type ProfileHandler, type Selection, variablesOf, VARIABLES_HINT, actionVariablesOf, ACTION_VARIABLES_HINT } from '#lib/schemas/profiles.ts';
	import { FileText, Pencil, Play, Plus, Power, PowerOff, Trash2, X } from '@lucide/svelte';
	import Dialog from './Dialog.svelte';
	import Panel from './Panel.svelte';

	/** One Profile: where it is kept, where it is on, the skills it chooses, and its own Event Handlers and Actions. A Profile kept in
	 * a Repo whose git ignores .coord_repo/ saves each change at once; any other collects changes for the SaveBar, then lands them. */
	let { name }: { name: string } = $props();
	const page = usePage();
	const stored = $derived(page.st!.profiles.profiles.find((x) => x.name === name));
	const icon = { class: 'sd-icon', size: 16, strokeWidth: 2 };
	const editable = $derived(!!stored && (stored.kept.save === 'at_once' || stored.kept.save === 'lands') && !stored.landing);

	/** Changes waiting for the SaveBar, in a Profile that lands. */
	let draft = $state<{ of: string; profile: KeptProfile; edits: number } | null>(null);
	const profile = $derived(draft?.of === name ? draft.profile : stored);
	const fields = (x: Profile) => ({ description: x.description, skills: x.skills, on_for: x.on_for, handlers: x.handlers, actions: x.actions });
	const save = (x: KeptProfile) => page.act({ type: 'profile_save', body: { kind: 'profile', name, seen: stored?.hash, change: fields(x) } });
	async function change(next: Partial<Profile>): Promise<void> {
		const changed = { ...profile!, ...next };
		if (stored?.kept.save === 'lands') draft = { of: name, profile: changed, edits: (draft?.of === name ? draft.edits : 0) + 1 };
		else await save(changed);
	}
	async function saveDraft(): Promise<string | void> {
		const out = await save(draft!.profile);
		if (out.error) return out.error;
		draft = null;
	}

	const repos = $derived(page.st!.repos.map((r) => r.repo).filter((r) => profile && onFor(profile.on_for, r)));
	const offFor = $derived(profile?.off_for ?? []);
	const setDefaults = (repo: string, on: boolean) => page.act({ type: 'repo_settings', body: { repo, settings: { defaults: on ? 'on' : 'off' } } });
	let offing = $state(false);
	let offTo = $state('');
	async function turnOff(): Promise<false | void> {
		const out = await setDefaults(offTo, false);
		if (out.error) return false;
	}
	let deleting = $state(false);
	async function remove(): Promise<false | void> {
		const out = await page.act({ type: 'profile_delete', body: { kind: 'profile', name } });
		if (out.error) return false;
		page.go('#skills=profile');
	}
	const skillsOf = (group: string) => page.st!.profiles.skills.filter((k) => k.group === group).map((k) => ({ name: k.name, description: k.description }));
	const choosable = $derived(page.st!.profiles.skill_groups.filter((g) => g.skills.length && !(profile && g.name in profile.skills)));
	const orgs = $derived([...new Set(page.st!.repos.map((r) => r.repo.split('/')[0]))]);
	const events = $derived(Object.keys(EVENTS).filter((e) => profile?.handlers.some((h) => h.event === e)) as Event[]);
	const builtins = $derived(stored?.base ? page.st!.profiles.builtins : []);
	/** A name for a new part, from what it is: lowercase words, numbered when taken. */
	function nameFor(want: string, taken: string[]): string {
		const base = want.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 36) || 'part';
		let n = base;
		for (let i = 2; taken.includes(n); i++) n = `${base}-${i}`;
		return n;
	}

	let addingHandler = $state(false);
	let handlerAt = $state<number | null>(null);
	let hEvent = $state<Event>('agent_started');
	let hText = $state('');
	let hEvery = $state('10');
	function openHandler(at: number | null): Promise<void> {
		handlerAt = at;
		const h = at === null ? undefined : profile!.handlers[at];
		hEvent = h?.event ?? 'agent_started';
		hText = h?.text ?? '';
		hEvery = String(h?.every ?? 10);
		addingHandler = true;
		return Promise.resolve();
	}
	async function saveHandler(): Promise<false | void> {
		const list = [...profile!.handlers];
		const was = handlerAt === null ? undefined : list[handlerAt];
		const h: ProfileHandler = { name: was?.name ?? nameFor(hEvent, list.map((x) => x.name)), event: hEvent, text: hText, ...(hEvent === 'turn_ended' ? { every: Number(hEvery) } : {}) };
		if (handlerAt === null) list.push(h);
		else list[handlerAt] = h;
		await change({ handlers: list });
	}

	let addingAction = $state(false);
	let actionAt = $state<number | null>(null);
	let aLabel = $state('');
	let aView = $state<ProfileAction['view']>('repo');
	let aTask = $state('');
	function openAction(at: number | null): Promise<void> {
		actionAt = at;
		const a = at === null ? undefined : profile!.actions[at];
		aLabel = a?.label ?? '';
		aView = a?.view ?? 'repo';
		aTask = a?.task ?? '';
		addingAction = true;
		return Promise.resolve();
	}
	async function saveAction(): Promise<false | void> {
		const list = [...profile!.actions];
		const was = actionAt === null ? undefined : list[actionAt];
		const a: ProfileAction = { name: was?.name ?? nameFor(aLabel, list.map((x) => x.name)), description: was?.description ?? '', label: aLabel, view: aView, task: aTask };
		if (actionAt === null) list.push(a);
		else list[actionAt] = a;
		await change({ actions: list });
	}

	let taking = $state(false);
	let takeFrom = $state('');
	async function take(): Promise<false | void> {
		await change({ skills: { ...profile!.skills, [takeFrom]: 'all' } });
	}
	let turning = $state(false);
	let turnTo = $state('');
	async function turnOn(): Promise<false | void> {
		await change({ on_for: [...profile!.on_for, turnTo] });
	}
</script>

{#snippet removeButton()}<Button variant="secondary" size="sm" id="delete-profile" icon={Trash2} onclick={() => { deleting = true; return Promise.resolve(); }}>Delete</Button>{/snippet}
{#snippet addSkills()}<Button variant="secondary" size="sm" icon={Plus} onclick={() => { takeFrom = choosable[0]?.name ?? ''; taking = true; return Promise.resolve(); }}>Take from a Skill Group</Button>{/snippet}
{#snippet offRepo()}<Button variant="secondary" size="sm" id="turn-off" icon={PowerOff} onclick={() => { offTo = page.st!.repos.map((r) => r.repo).find((r) => !offFor.includes(r)) ?? ''; offing = true; return Promise.resolve(); }}>Turn off for a Repo</Button>{/snippet}
{#snippet addRepo()}<Button variant="secondary" size="sm" id="turn-on" icon={Plus} onclick={() => { turnTo = `${orgs[0]}/*`; turning = true; return Promise.resolve(); }}>Turn on for an org or Repo</Button>{/snippet}
{#snippet addHandler()}<Button variant="secondary" size="sm" id="add-handler" icon={Plus} onclick={() => openHandler(null)}>Add Event Handler</Button>{/snippet}
{#snippet addAction()}<Button variant="secondary" size="sm" id="add-action" icon={Plus} onclick={() => openAction(null)}>Add Action</Button>{/snippet}

{#if !profile}
	<p class="empty">No profile named {name}.</p>
{:else}
	<div class="content-stack" data-view="kept-profile">
		<div class="page-head">
			<div class="titles">
				<div class="row-line"><h1 class="title mono">{profile.name}</h1>{#if profile.base}<Badge tone="info">Every Agent</Badge>{:else if profile.defaults}<Badge tone="info">Built in</Badge>{:else if profile.moving}<Badge tone="warning">From before</Badge>{:else}<Badge tone="accent">{profile.kept.repo}</Badge>{/if}</div>
				<p class="body-sm sub">{profile.description}</p>
			</div>
		</div>

		<Panel title="Kept in" sub={profile.base || profile.defaults ? 'Built in: it ships with the coordinator and is never edited.' : profile.moving ? 'From before Profiles were kept in Repos: in effect as it is, until you move it into a Repo on the Profiles tab.' : profile.kept.save === 'at_once' ? `Saved at once: ${profile.kept.repo}'s git ignores .coord_repo/.` : `Changes collect until you save them, then land in ${profile.kept.repo} as one commit, the way it lands.`} actions={editable ? removeButton : undefined} data-test="kept">
			<div class="rows">
				<div class="row-item">
					<FileText {...icon} />
					<div class="row-main">
						<span class="mono">{profile.kept.folder}</span>
						<div class="body-sm sub">{profile.base || profile.defaults ? 'Ships with the coordinator.' : profile.moving ? 'Waiting to move into a Repo.' : `In ${profile.kept.repo}, so whoever has that Repo gets it too.`}</div>
					</div>
					{#if profile.landing}<Badge tone="warning">PR open</Badge>{/if}
				</div>
				{#if profile.landing}
					<div class="row-item body-sm"><div class="row-main"><span>{profile.landing.text}</span>{#if profile.landing.link}<a href={profile.landing.link}>{profile.landing.link.replace('https://github.com/', '')}</a>{/if}</div></div>
				{/if}
			</div>
		</Panel>

		<Panel title="Turned on for" sub={profile.defaults ? 'Every Repo, new or existing, unless you turn it off there; its skills and Event Handlers are then yours to bring back in your own Profiles.' : 'Every Agent in these Repos gets it.'} actions={editable ? addRepo : profile.defaults ? offRepo : undefined} data-test="on-for">
			<div class="rows">
				{#if profile.base}<div class="row-item body-sm">Every Repo, first</div>
				{:else if profile.defaults}
					<div class="row-item body-sm">Every Repo, new or existing{offFor.length ? ', except:' : ''}</div>
					{#each offFor as r (r)}
						<div class="row-item" data-off-for={r}><div class="row-main"><span class="mono">{r}</span><span class="body-sm sub">Turned off</span></div>
							<button type="button" class="sd-iconbtn" aria-label="Turn back on for {r}" title="Turn back on for {r}" onclick={() => setDefaults(r, true)}><Power {...icon} /></button></div>
					{/each}
				{:else}
					{#each profile.on_for as r (r)}
						<div class="row-item" data-on-for={r}><div class="row-main"><span class="mono">{r === '*' ? 'Every Repo' : r}</span><span class="body-sm sub">{r === '*' ? 'Every Repo, now and later' : r.endsWith('/*') ? `Every ${r.slice(0, -2)} repo, now and later: ${repos.filter((x) => x.startsWith(r.slice(0, -1))).join(', ')}` : 'This repo'}</span></div>
							{#if editable}<button type="button" class="sd-iconbtn" aria-label="Turn off for {r}" title="Turn off for {r}" onclick={() => change({ on_for: profile.on_for.filter((x) => x !== r) })}><X {...icon} /></button>{/if}</div>
					{:else}<p class="empty">Nowhere yet: no Agent gets it.</p>{/each}
				{/if}
			</div>
		</Panel>

		<Panel title="Skills" sub="From each Skill Group it takes from: all of it, which holds as the Skill Group changes, or the skills checked." actions={editable ? addSkills : undefined} data-test="skills">
			<div class="rows">
				{#each Object.entries(profile.skills) as [from, sel] (from)}
					<div class="row-item" data-from={from}>
						<div class="row-main">
							<div class="row-line"><a class="mono" href={partHash('skill_group', from)}>{from}</a></div>
							{#if editable}
								<Checklist label="Skills from {from}" items={skillsOf(from).map((k) => ({ id: k.name, label: k.name, description: k.description }))} checked={sel} selectAll filter={skillsOf(from).length > 8}
									onchange={({ checked }: { checked: Selection }) => change({ skills: { ...profile.skills, [from]: checked } })} />
							{:else}
								<div class="body-sm sub mono-sm">{sel === 'all' ? skillsOf(from).map((k) => k.name).join(', ') : Array.isArray(sel) ? sel.join(', ') : ''}</div>
							{/if}
						</div>
						{#if editable}<button type="button" class="sd-iconbtn" aria-label="Stop taking from {from}" title="Stop taking from {from}" onclick={() => change({ skills: Object.fromEntries(Object.entries(profile.skills).filter(([k]) => k !== from)) })}><X {...icon} /></button>{/if}
					</div>
				{:else}<p class="empty">Takes no skills yet.</p>{/each}
			</div>
		</Panel>

		<Panel title="Event Handlers" sub="What its Agents are told at each Event, written here for this Profile." actions={editable ? addHandler : undefined} data-test="handlers">
			<div class="rows">
				{#each builtins as b (b.name)}
					<div class="row-item" data-builtin={b.name}>
						<div class="row-main"><div class="row-line"><span class="body-sm">{EVENTS[b.event as Event].label}</span><span class="mono body-sm sub">{b.event}</span><Badge>Built in</Badge></div><div class="body-sm sub clamp">{b.description}</div></div>
					</div>
				{/each}
				{#each events as e (e)}
					{#each profile.handlers.map((h, at) => ({ h, at })).filter(({ h }) => h.event === e) as { h, at } (at)}
						<div class="row-item" data-handler={at}>
							<div class="row-main">
								<div class="row-line"><span class="body-sm"><strong>{EVENTS[e].label}</strong></span><span class="mono body-sm sub">{e}</span>{#if everyText(e, h.every)}<Badge>{everyText(e, h.every)}</Badge>{/if}</div>
								<div class="body-sm sub clamp">{h.text}</div>
								<div class="body-sm sub" data-test="handler-variables">Variables <span class="mono">{Object.keys(variablesOf(e)).map((k) => `{{${k}}}`).join(' ')}</span></div>
							</div>
							{#if editable}
								<button type="button" class="sd-iconbtn" aria-label="Edit this Event Handler" title="Edit" onclick={() => openHandler(at)}><Pencil {...icon} /></button>
								<button type="button" class="sd-iconbtn" aria-label="Remove this Event Handler" title="Remove" onclick={() => change({ handlers: profile.handlers.filter((_, k) => k !== at) })}><X {...icon} /></button>
							{/if}
						</div>
					{/each}
				{:else}{#if !builtins.length}<p class="empty">No Event Handlers yet.</p>{/if}{/each}
			</div>
		</Panel>

		<Panel title="Actions" sub="Buttons on the views of the Repos this Profile is on for; pressed, each starts an Agent told its task, with this Profile." actions={editable ? addAction : undefined} data-test="actions">
			<div class="rows">
				{#each profile.actions as a, at (a.name)}
					<div class="row-item" data-action={a.name}>
						<Play {...icon} />
						<div class="row-main">
							<div class="row-line"><strong>{a.label}</strong><Badge>{ACTION_VIEWS[a.view].label}</Badge></div>
							<div class="body-sm sub clamp">{a.task}</div>
							<div class="body-sm sub" data-test="action-variables">Variables <span class="mono">{Object.keys(actionVariablesOf(a.view)).map((k) => `{{${k}}}`).join(' ')}</span></div>
						</div>
						{#if editable}
							<button type="button" class="sd-iconbtn" aria-label="Edit this Action" title="Edit" onclick={() => openAction(at)}><Pencil {...icon} /></button>
							<button type="button" class="sd-iconbtn" aria-label="Remove this Action" title="Remove" onclick={() => change({ actions: profile.actions.filter((_, k) => k !== at) })}><X {...icon} /></button>
						{/if}
					</div>
				{:else}<p class="empty">No Actions yet.</p>{/each}
			</div>
		</Panel>

		{#if stored?.kept.save === 'lands'}
			<SaveBar changes={draft?.of === name ? draft.edits : 0} onsave={saveDraft} ondiscard={() => (draft = null)} />
		{/if}
	</div>
{/if}

<Dialog id="handler-dialog" form="handler-form" title={handlerAt === null ? `Add a handler to ${name}` : 'Edit handler'} sub={EVENTS[hEvent].when + ' ' + EVENTS[hEvent].how} icon="plus" action={handlerAt === null ? 'Add' : 'Done'} disabled={!hText.trim()} bind:open={addingHandler} onsubmit={saveHandler}>
	<div class="sd-field">
		<label class="sd-field-label" for="h-event">Event</label>
		<div class="sd-select-wrap">
			<select class="sd-input sd-select" id="h-event" bind:value={hEvent}>
				{#each Object.entries(EVENTS) as [k, e] (k)}<option value={k}>{e.label}</option>{/each}
			</select><Icon name="chevron-down" />
		</div>
	</div>
	{#if hEvent === 'turn_ended'}<Field label="Every how many turns" id="h-every" type="number" min="1" max="100" bind:value={hEvery} />{/if}
	<div class="sd-field">
		<label class="sd-field-label" for="h-text">What the Agent is told</label>
		<textarea class="sd-input sd-textarea" id="h-text" rows="6" bind:value={hText}></textarea>
		<span class="sd-field-hint" data-test="dialog-variables">{VARIABLES_HINT}</span>
		{#each Object.entries(variablesOf(hEvent)) as [k, d] (k)}<span class="sd-field-hint"><span class="mono">{'{{'}{k}{'}}'}</span> {d}</span>{/each}
	</div>
</Dialog>

<Dialog id="action-dialog" form="action-form" title={actionAt === null ? `Add an action to ${name}` : 'Edit action'} sub="A button on a view of each Repo this Profile is on for." icon="plus" action={actionAt === null ? 'Add' : 'Done'} disabled={!aLabel.trim() || !aTask.trim()} bind:open={addingAction} onsubmit={saveAction}>
	<Field label="Button label" id="a-label" placeholder="Release" bind:value={aLabel} />
	<div class="sd-field">
		<label class="sd-field-label" for="a-view">Shows on</label>
		<div class="sd-select-wrap">
			<select class="sd-input sd-select" id="a-view" bind:value={aView}>
				{#each Object.entries(ACTION_VIEWS) as [k, v] (k)}<option value={k}>{v.label}</option>{/each}
			</select><Icon name="chevron-down" />
		</div>
	</div>
	<div class="sd-field">
		<label class="sd-field-label" for="a-task">Its Agent's task</label>
		<textarea class="sd-input sd-textarea" id="a-task" rows="5" bind:value={aTask}></textarea>
		<span class="sd-field-hint" data-test="dialog-variables">{ACTION_VARIABLES_HINT}</span>
		{#each Object.entries(actionVariablesOf(aView)) as [k, d] (k)}<span class="sd-field-hint"><span class="mono">{'{{'}{k}{'}}'}</span> {d}</span>{/each}
	</div>
</Dialog>

<Dialog id="take-dialog" form="take-form" title="Take from a Skill Group" sub="All of its skills to start; uncheck any after." icon="plus" action="Add" disabled={!takeFrom} bind:open={taking} onsubmit={take}>
	<div class="sd-field">
		<label class="sd-field-label" for="take-from">Skill Group</label>
		<div class="sd-select-wrap">
			<select class="sd-input sd-select sd-input-mono" id="take-from" bind:value={takeFrom}>
				{#each choosable as x (x.name)}<option value={x.name}>{x.name}</option>{/each}
			</select><Icon name="chevron-down" />
		</div>
	</div>
</Dialog>

<Dialog id="off-dialog" form="off-form" title="Turn {name} off" sub="No Agent in that Repo gets it; bring back what you want in your own Profiles." icon={PowerOff} action="Turn off" disabled={!offTo} bind:open={offing} onsubmit={turnOff}>
	<div class="sd-field">
		<label class="sd-field-label" for="off-to">For</label>
		<div class="sd-select-wrap">
			<select class="sd-input sd-select sd-input-mono" id="off-to" bind:value={offTo}>
				{#each page.st!.repos.filter((r) => !offFor.includes(r.repo)) as r (r.repo)}<option value={r.repo}>{r.repo}</option>{/each}
			</select><Icon name="chevron-down" />
		</div>
	</div>
</Dialog>

<Dialog id="turn-dialog" form="turn-form" title="Turn {name} on" sub="Every Agent there gets it." icon="plus" action="Turn on" disabled={!turnTo} bind:open={turning} onsubmit={turnOn}>
	<div class="sd-field">
		<label class="sd-field-label" for="turn-to">For</label>
		<div class="sd-select-wrap">
			<select class="sd-input sd-select sd-input-mono" id="turn-to" bind:value={turnTo}>
				{#if !profile?.on_for.includes('*')}<option value="*">Every Repo</option>{/if}
				{#each orgs as o (o)}<option value="{o}/*">{o}/* (every {o} repo)</option>{/each}
				{#each page.st!.repos as r (r.repo)}<option value={r.repo}>{r.repo}</option>{/each}
			</select><Icon name="chevron-down" />
		</div>
	</div>
</Dialog>

<Dialog id="delete-profile-dialog" form="delete-profile-form" title="Delete {name}" sub={stored?.kept.save === 'lands' ? `Its folder is removed from ${stored?.kept.repo}, landed the way it lands.` : `Its folder is removed from ${stored?.kept.repo ?? 'its Repo'}.`} icon={Trash2} action="Delete" bind:open={deleting} onsubmit={remove}>
	<p class="body-sm">No Agent gets it after this.</p>
</Dialog>
