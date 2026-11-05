<script lang="ts">
	import Settings from '#lib/service-dark/components/Settings.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { SECRETS_CATEGORY, secretsCategory, type SecretsView } from '#lib/schemas/secrets.ts';
	import SlotLink from './SlotLink.svelte';
	import { untrack } from 'svelte';
	import { z } from 'zod';

	/** One slot's secrets: its worktree's .env.secrets in the kit's Settings, names, states, and values all read on request. */
	let { slot }: { slot: string } = $props();
	const page = usePage();

	let secrets = $state<SecretsView>({ ignored: true, keys: [] });
	let value = $state<Record<string, any>>({ [SECRETS_CATEGORY]: {} });
	let category = $state<string>(SECRETS_CATEGORY);
	let note = $state('');
	const schema = $derived(z.object({ [SECRETS_CATEGORY]: secretsCategory(secrets, 'worktree') }));

	/** A slot's names and values are in no polled state: both come on this request, while the view is open. */
	async function load(): Promise<void> {
		const out: Record<string, any> = await page.post('secrets', { slot }).catch(() => ({ error: 'the server did not answer' }));
		if (out.error) return void (note = out.error);
		secrets = out.secrets;
		value = { [SECRETS_CATEGORY]: out.values ?? {} };
	}
	$effect(() => void (slot && untrack(load)));

	async function save({ changes }: { changes: Record<string, unknown> }): Promise<string | void> {
		const out = await page.post('secrets', { slot, changes }).catch(() => ({ error: 'the server did not answer' }));
		if (out.error) return out.error;
		note = `${Object.keys(changes).join(', ')} saved to .env.secrets.`;
		await load();
	}
</script>

<div class="content-stack" data-view="slot-secrets" data-slot-secrets={slot}>
	<div class="page-head">
		<div class="titles">
			<h1 class="title mono">{slot}</h1>
			<p class="body-sm sub">The secrets in <SlotLink {slot} />'s worktree, its own .env.secrets, saved there with Save; the repo's main checkout keeps its own.</p>
		</div>
	</div>
	<p id="slot-secrets-note" class="form-note" role="status">{note}</p>
	<Settings {schema} bind:value bind:category label="Slot secrets" onsave={save} />
</div>
