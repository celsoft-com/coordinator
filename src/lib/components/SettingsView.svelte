<script lang="ts">
	import Settings from '#lib/service-dark/components/Settings.svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import { Pencil, Plus } from '@lucide/svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { SETTINGS, SETTINGS_SCHEMA } from '#lib/schemas/settings.ts';
	import { untrack } from 'svelte';
	import { z } from 'zod';

	/** The server's settings in the kit's Settings, each valid change sent to the bus as the kit waits on it; typing waits a moment first. */
	const page = usePage();

	/** GitHub logins as a category of its own page: each row the login and how its check went; the login dialog adds and edits them. */
	const schema = SETTINGS_SCHEMA.extend({
		github: z
			.object({ logins: z.array(z.object({ login: z.string(), status: z.string() })).default([]).meta({ title: 'Logins' }) })
			.meta({ title: 'GitHub', icon: 'key-round', description: "Each login's SSH key and commit identity, and the orgs that use it. The bus writes them into every repo of those orgs it keeps." })
	});
	const loginRows = () =>
		(page.st?.logins ?? []).map((l) => ({ login: l.login, status: `${!l.check ? 'Not checked yet' : l.check.ok ? 'Checked' : `Problem: ${l.check.text}`} · ${l.name} <${l.email}> · ${l.orgs.join(', ')}` }));

	function stored(): Record<string, Record<string, unknown>> {
		const values: Record<string, Record<string, unknown>> = {};
		for (const f of page.st?.settings ?? []) {
			const category = SETTINGS[f.name]?.category;
			if (category) (values[category] ??= {})[f.name] = f.value;
		}
		values.github = { logins: loginRows() };
		return values;
	}

	let value = $state(untrack(stored));
	// The logins change on the bus, not here: each poll's list replaces the shown one.
	$effect(() => {
		const rows = loginRows();
		untrack(() => (value = { ...value, github: { logins: rows } } as typeof value));
	});
	let category = $state<string>();

	/** Save one change; a refusal's sentence shows under the setting, and the kit puts its saved value back. */
	async function changed({ path, value: v }: { path: string; value: unknown }): Promise<string | void> {
		const out = await page.post('settings', { [path.split('.')[1]]: v });
		if (out.error) return out.error;
		await page.poll();
	}
</script>

{#snippet githubPage(p: { values: Record<string, unknown> })}
	<div><Button variant="secondary" size="sm" id="add-login" icon={Plus} onclick={() => page.open('login')}>Add a login</Button></div>
	<div class="rows">
		{#each p.values.logins as { login: string; status: string }[] as l (l.login)}
			<button type="button" class="row-item row-link" data-login={l.login} aria-label="Edit login {l.login}" onclick={() => page.open('login', l.login)}>
				<div class="row-main"><span class="mono">{l.login}</span><span class="body-sm sub">{l.status}</span></div>
				<Pencil class="sd-icon" size={16} strokeWidth={2} />
			</button>
		{:else}<p class="empty">No logins yet.</p>{/each}
	</div>
{/snippet}

<div class="content-stack" data-view="settings">
	<div class="page-head">
		<div class="titles">
			<h1 class="title">Settings</h1>
			<p class="body-sm sub">The server's settings, saved on the bus. Each change applies at once.</p>
		</div>
	</div>
	<Settings {schema} bind:value bind:category label="Server settings" onchange={changed} pages={{ github: githubPage }} />
</div>
