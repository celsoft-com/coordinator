<script lang="ts">
	import Settings from '#lib/service-dark/components/Settings.svelte';
	import Checklist from '#lib/service-dark/components/Checklist.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { repoSettingsSchema, shownSettings, storedValue } from '#lib/schemas/repoSettings.ts';
	import { onFor, profileHash, profilesFor } from '#lib/schemas/profiles.ts';
	import { untrack } from 'svelte';

	/** One repo's settings in the kit's Settings, each valid change sent to the bus at once as repo_settings; its Agents
	 * category is a page of its own: the Profiles on for it, checked, and put in the order its agents get them. */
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

	/** Every Profile but base, in the order this Repo's agents get them: defaults first, then each by the Repo's order, the rest by name. */
	const repoSettings = () => page.st!.repos.find((r) => r.repo === repo)!.settings;
	const others = () => page.st!.profiles.profiles.filter((p) => !p.base && !p.defaults);
	function profileItems() {
		const order = repoSettings().order;
		const rank = (n: string) => (order.includes(n) ? order.indexOf(n) : order.length);
		const defaults = page.st!.profiles.profiles.find((p) => p.defaults);
		const rest = others().sort((x, y) => rank(x.name) - rank(y.name) || x.name.localeCompare(y.name));
		return [...(defaults ? [defaults] : []), ...rest].map((p) => ({
			id: p.name, label: p.name,
			description: [p.description, p.defaults ? 'Built in.' : p.moving ? 'From before; move it into a Repo on the Profiles tab.' : `Kept in ${p.kept.repo}.`].filter(Boolean).join(' ')
		}));
	}
	let items = $state(untrack(profileItems));
	/** The Profiles on for this Repo now: defaults unless turned off, and each whose on_for names it. */
	const onNow = () => profilesFor(page.st!.profiles.profiles, repo, repoSettings()).filter((p) => !p.base).map((p) => p.name);
	/** One Profile turned on or off here: defaults is this Repo's setting, any other changes its own on_for, saved where it is kept. */
	async function toggled(checked: 'all' | 'none' | string[]): Promise<string | void> {
		const now = checked === 'all' ? items.map((i) => i.id) : checked === 'none' ? [] : checked;
		const was = onNow();
		for (const name of [...now.filter((n) => !was.includes(n)), ...was.filter((n) => !now.includes(n))]) {
			const on = now.includes(name);
			const p = page.st!.profiles.profiles.find((x) => x.name === name)!;
			if (p.defaults) {
				const out = await page.act({ type: 'repo_settings', body: { repo, settings: { defaults: on ? 'on' : 'off' } } });
				if (out.error) return out.error;
				continue;
			}
			const broad = p.on_for.filter((r) => r !== repo && onFor([r], repo));
			if (!on && broad.length) return `${name} is on for ${broad.join(', ')}; change that on its page.`;
			const out = await page.act({ type: 'profile_save', body: { kind: 'profile', name, seen: p.hash, change: { on_for: on ? [...p.on_for, repo] : p.on_for.filter((r) => r !== repo) } } });
			if (out.error) return out.error;
		}
	}
	async function reordered(): Promise<string | void> {
		const out = await page.act({ type: 'repo_settings', body: { repo, settings: { order: items.filter((i) => i.id !== 'defaults').map((i) => i.id) } } });
		if (out.error) return out.error;
	}
</script>

{#snippet agentsPage()}
	<p class="body-sm sub">Every Agent gets <a class="mono" href={profileHash('base')}>base</a> first, then each Profile checked here, top to bottom: its skills added, and its Event Handlers told in this order. Checking one turns it on for this Repo on that Profile itself, saved where it is kept.</p>
	<Checklist label="Profiles" hint="Drag to order them; a Profile newly on goes last. defaults is on for every Repo until you turn it off here." bind:items reorder
		checked={onNow()} onchange={({ checked }) => toggled(checked)} onreorder={() => reordered()} />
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
