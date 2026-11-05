<script lang="ts">
	import Settings from '#lib/service-dark/components/Settings.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { SECRETS_CATEGORY, secretsCategory, type SecretsTarget, type SecretsView } from '#lib/schemas/secrets.ts';
	import { repoHash } from '#lib/view.ts';
	import SlotLink from './SlotLink.svelte';
	import { untrack } from 'svelte';
	import { z } from 'zod';

	/** One .env.secrets in the kit's Settings: a repo's main checkout's or a slot's worktree's, names, states, and values all read on request. */
	let { target }: { target: SecretsTarget } = $props();
	const page = usePage();

	let secrets = $state<SecretsView>({ ignored: true, keys: [] });
	let value = $state<Record<string, any>>({ [SECRETS_CATEGORY]: {} });
	let category = $state<string>(SECRETS_CATEGORY);
	let note = $state('');
	const name = $derived('slot' in target ? target.slot : target.repo);
	const schema = $derived(z.object({ [SECRETS_CATEGORY]: secretsCategory(secrets, 'slot' in target ? 'worktree' : 'repo') }));

	/** Values are in no polled state: they come on this request, while the view is open. */
	async function load(): Promise<void> {
		const out: Record<string, any> = await page.post('secrets', { ...target }).catch(() => ({ error: 'the server did not answer' }));
		if (out.error) return void (note = out.error);
		secrets = out.secrets;
		value = { [SECRETS_CATEGORY]: out.values ?? {} };
	}
	$effect(() => void (name && untrack(load)));

	async function save({ changes }: { changes: Record<string, unknown> }): Promise<string | void> {
		const out = await page.post('secrets', { ...target, changes }).catch(() => ({ error: 'the server did not answer' }));
		if (out.error) return out.error;
		note = `${Object.keys(changes).join(', ')} saved to .env.secrets.`;
		await load();
	}
</script>

<div class="content-stack" data-view="secrets" data-secrets-of={name}>
	<div class="page-head">
		<div class="titles">
			<h1 class="title mono">{name}</h1>
			{#if 'slot' in target}
				<p class="body-sm sub">The secrets in <SlotLink slot={target.slot} />'s worktree, its own .env.secrets, saved there with Save; the repo's main checkout keeps its own.</p>
			{:else}
				<p class="body-sm sub">The secrets in <a class="mono-sm" href={repoHash(target.repo)}>{target.repo}</a>'s main checkout, its .env.secrets, saved there with Save; each slot's worktree keeps its own.</p>
			{/if}
		</div>
	</div>
	<p id="secrets-note" class="form-note" role="status">{note}</p>
	<Settings {schema} bind:value bind:category label="Secrets" onsave={save} />
</div>
