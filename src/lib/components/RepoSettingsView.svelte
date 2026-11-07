<script lang="ts">
	import Settings from '#lib/service-dark/components/Settings.svelte';
	import Checklist from '#lib/service-dark/components/Checklist.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { repoSettingsSchema, shownSettings, storedValue } from '#lib/schemas/repoSettings.ts';
	import { partHash } from '#lib/schemas/profiles.ts';
	import { untrack } from 'svelte';

	/** One repo's settings in the kit's Settings, each valid change sent to the bus at once as repo_settings; its Agents
	 * category is a page of its own, the profiles its agents get after the base profile, checked and put in order. */
	let { repo }: { repo: string } = $props();
	const page = usePage();

	const stored = () => shownSettings(page.st?.repos.find((r) => r.repo === repo)?.settings ?? {});
	let value = $state(untrack(stored));
	let category = $state<string>();
	const schema = $derived(repoSettingsSchema());

	/** Save one change; a refusal's sentence shows under the setting, and the kit puts its saved value back. */
	async function changed({ path, value: v }: { path: string; value: unknown }): Promise<string | void> {
		const out = await page.post('act', { type: 'repo_settings', body: { repo, settings: { [path.split('.')[1]]: storedValue(v) } } });
		if (out.error) return out.error;
		await page.poll();
	}

	/** Every profile of the user's, the repo's own first in their order, then the rest by name. */
	function profileItems(chosen: string[]) {
		const own = (page.st?.profiles.profiles ?? []).filter((p) => !p.base);
		const first = chosen.map((n) => own.find((p) => p.name === n)).filter((p) => !!p);
		const rest = own.filter((p) => !chosen.includes(p.name));
		return [...first, ...rest].map((p) => ({ id: p.name, label: p.name, description: p.description }));
	}
	let items = $state(untrack(() => profileItems((value.agents?.profiles as string[]) ?? [])));
	/** The checked profiles in the list's order: what the repo stores. */
	const inOrder = (checked: 'all' | 'none' | string[]) => {
		const ids = items.map((i) => i.id);
		return checked === 'all' ? ids : checked === 'none' ? [] : ids.filter((id) => checked.includes(id));
	};
</script>

{#snippet agentsPage(p: { values: Record<string, unknown>; set: (key: string, value: unknown) => Promise<string | void> })}
	<p class="body-sm sub">Every agent gets the <a class="mono" href={partHash('profile', 'base')}>base</a> profile first, then these, top to bottom: their skills are added, and their event handlers given in this order.</p>
	<Checklist label="Profiles" hint="Check the ones this repo's agents get; drag to order them." bind:items reorder
		checked={(p.values.profiles as string[]) ?? []}
		onchange={({ checked }) => p.set('profiles', inOrder(checked))}
		onreorder={() => p.set('profiles', inOrder((p.values.profiles as string[]) ?? []))} />
{/snippet}

<div class="content-stack" data-view="repo-settings" data-repo-settings={repo}>
	<div class="page-head">
		<div class="titles">
			<h1 class="title mono">{repo}</h1>
			<p class="body-sm sub">This repo's settings, saved on its record on the bus, each change applying at once; its secrets are on its Secrets view.</p>
		</div>
	</div>
	<Settings {schema} bind:value bind:category label="Repo settings" onchange={changed} pages={{ agents: agentsPage }} />
</div>
