<script lang="ts">
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import Field from '#lib/service-dark/components/Field.svelte';
	import Icon from '#lib/service-dark/components/Icon.svelte';
	import Tabs from '#lib/service-dark/components/Tabs.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { fieldError } from '#lib/schemas/check.ts';
	import { hashOf } from '#lib/view.ts';
	import { PartName, partHash, profileHash, type KeptProfile } from '#lib/schemas/profiles.ts';
	import { FolderInput, FolderPlus, Plus } from '@lucide/svelte';
	import Dialog from './Dialog.svelte';
	import Panel from './Panel.svelte';

	/** Two tabs: Skills, every skill group read as it is now, and Profiles, the one thing the user makes, each linking to its page. */
	const page = usePage();
	const v = $derived(page.st!.profiles);
	const tab = $derived(hashOf(page.hash, 'skills') === 'skill_group' ? 'skill_group' : 'profile');
	const moving = $derived(v.profiles.filter((p) => p.moving));
	const tabs = $derived([
		{ id: 'skill_group', label: 'Skills', count: v.skill_groups.length },
		{ id: 'profile', label: 'Profiles', count: v.profiles.length }
	]);
	const KIND_LABELS = { default: 'Shipped', extra: 'Shipped', attached: 'Attached folder', npx: 'npx skills', plugin: 'Marketplace plugin' } as const;
	const n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'}`;
	const onText = (p: KeptProfile) =>
		p.base ? 'Every Repo, first' : p.defaults ? (p.off_for?.length ? `Every Repo but ${p.off_for.join(', ')}` : 'Every Repo')
			: p.on_for.includes('*') ? 'On for every Repo' : p.on_for.length ? `On for ${p.on_for.join(', ')}` : 'On for nothing yet';

	let making = $state(false);
	let newName = $state('');
	let newKept = $state('');
	let newNote = $state('');
	const nameError = $derived(newName ? fieldError(PartName, newName) || (v.profiles.some((p) => p.name === newName) ? `A Profile named ${newName} exists. Choose another name.` : '') : '');
	async function createProfile(): Promise<false | void> {
		const out = await page.act({ type: 'profile_save', body: { kind: 'profile', name: newName, repo: newKept, change: {} } });
		if (out.error) return void (newNote = out.error), false;
		page.go(profileHash(newName));
	}

	let moveOpen = $state(false);
	let moveTo = $state('');
	let moveNote = $state('');
	async function move(): Promise<false | void> {
		const out = await page.act({ type: 'profiles_move', body: { repo: moveTo } });
		if (out.error) return void (moveNote = out.error), false;
	}
</script>

{#snippet newProfile()}<Button variant="secondary" size="sm" id="new-profile" icon={Plus} onclick={() => { newName = newKept = newNote = ''; making = true; return Promise.resolve(); }}>New Profile</Button>{/snippet}
{#snippet attach()}<Button variant="secondary" size="sm" id="attach-folder" onclick={() => page.open('part', 'attachment')} icon={FolderPlus}>Attach a folder</Button>{/snippet}
{#snippet moveButton()}<Button variant="secondary" size="sm" id="move-profiles" icon={FolderInput} onclick={() => { moveTo = moveNote = ''; moveOpen = true; return Promise.resolve(); }}>Move into a Repo</Button>{/snippet}

<div class="content-stack" data-view="profiles">
	<div class="page-head">
		<div class="titles">
			<h1 class="title">Skills</h1>
			<p class="body-sm sub">Skills come from their Skill Groups, each read as it is now. A Profile chooses skills, holds its own Event Handlers and Actions, is kept in a Repo, and is turned on for the Repos you choose.</p>
		</div>
	</div>
	<div id="profiles-tabs"><Tabs items={tabs} value={tab} label="Kind" onchange={(id) => page.go('#skills=' + id)} /></div>
	{#if tab === 'profile'}
		{#if moving.length}
			<Panel title="From before" sub="Profiles from before they were kept in Repos, in effect as they are. Move them into a Repo you pick, such as your own settings Repo, as one change landed there." actions={moveButton} data-test="moving">
				<div class="rows">
					{#each moving as p (p.name)}
						<a class="row-item row-link" href={profileHash(p.name)} data-moving={p.name}>
							<div class="row-main"><div class="row-line"><span class="mono">{p.name}</span><Badge tone="warning">From before</Badge></div><div class="body-sm sub">{p.description}</div></div>
							<div class="counts body-sm">{onText(p)}</div>
						</a>
					{/each}
				</div>
			</Panel>
		{/if}
		<Panel title="Profiles" sub="Each chooses skills, holds its own Event Handlers and Actions, and is turned on for some Repos. Every Agent gets base first, then defaults unless its Repo turns it off, then each Profile turned on for its Repo." actions={newProfile} data-test="profiles">
			<div class="rows">
				{#each v.profiles.filter((p) => !p.moving) as p (p.name)}
					<a class="row-item row-link" href={profileHash(p.name)} data-profile={p.name}>
						<div class="row-main">
							<div class="row-line"><span class="mono">{p.name}</span>{#if p.base}<Badge tone="info">Every Agent</Badge>{:else if p.defaults}<Badge tone="info">Built in</Badge>{:else}<Badge tone="accent">{p.kept.repo}</Badge>{/if}{#if p.landing}<Badge tone="warning">PR open</Badge>{/if}</div>
							<div class="body-sm sub">{p.description}</div>
							<div class="body-sm sub">{n(Object.keys(p.skills).length, 'Skill Group')}, {p.base ? 'the Built-in Handlers' : n(p.handlers.length, 'Event Handler')}, {n(p.actions.length, 'Action')}</div>
						</div>
						<div class="counts body-sm">{onText(p)}</div>
					</a>
				{/each}
			</div>
		</Panel>
	{:else}
		<Panel title="Skills" sub="Each Skill Group, read as it is now: base and extra, which the coordinator ships; each folder you attach; each source npx skills installed from; and each marketplace plugin. Profiles choose skills from them." actions={attach} data-test="list-skill_group">
			<div class="rows">
				{#each v.skill_groups as g (g.name)}
					<a class="row-item row-link" href={partHash('skill_group', g.name)} data-part="skill_group:{g.name}">
						<div class="row-main">
							<div class="row-line"><span class="mono">{g.name}</span><Badge tone="info">{KIND_LABELS[g.source]}</Badge>{#if g.missing}<Badge tone="danger">Missing</Badge>{/if}<span class="body-sm sub">{n(g.skills.length, 'skill')}</span></div>
							<div class="body-sm sub">{g.description}</div>
							{#if g.folder}<div class="body-sm sub mono-sm">{g.folder}</div>{/if}
						</div>
						<div class="counts body-sm">{g.used_by.length ? `Used by ${g.used_by.join(', ')}` : 'Not used'}</div>
					</a>
				{/each}
			</div>
		</Panel>
	{/if}
</div>

<Dialog id="new-profile-dialog" form="new-profile-form" title="New Profile" sub="On its page next, turn it on for orgs and Repos, and add its skills, Event Handlers, and Actions." icon="plus" action="Create" disabled={!newName || !!nameError || !newKept} note={newNote} bind:open={making} onsubmit={createProfile}>
	<Field label="Name" id="new-profile-name" mono required placeholder="frontend" autocapitalize="off" autocomplete="off" spellcheck="false" error={nameError || undefined} hint="Lowercase words joined by hyphens; it cannot change later." bind:value={newName} />
	{@render repoPicker('new-profile-kept', 'Kept in', () => newKept, (r) => (newKept = r))}
	<p class="sd-field-hint">A Repo you keep, such as your own settings Repo. Whoever has it gets the Profile too; each change is saved there, landed the way it lands unless its git ignores .coord_repo/.</p>
</Dialog>

<Dialog id="move-profiles-dialog" form="move-profiles-form" title="Move Profiles from before" sub="Each becomes a folder in the Repo's .coord_repo/profiles/, landed there as one change. One whose name the Repo has already stays here." icon={FolderInput} action="Move" disabled={!moveTo} note={moveNote} bind:open={moveOpen} onsubmit={move}>
	{@render repoPicker('move-to', 'Into', () => moveTo, (r) => (moveTo = r))}
</Dialog>

{#snippet repoPicker(id: string, label: string, get: () => string, set: (r: string) => void)}
	<div class="sd-field">
		<label class="sd-field-label" for={id}>{label}</label>
		<div class="sd-select-wrap">
			<select class="sd-input sd-select sd-input-mono" {id} value={get()} onchange={(e) => set((e.currentTarget as HTMLSelectElement).value)}>
				<option value="" disabled>Choose a Repo</option>
				{#each page.st!.repos as r (r.repo)}<option value={r.repo}>{r.repo}</option>{/each}
			</select><Icon name="chevron-down" />
		</div>
	</div>
{/snippet}
