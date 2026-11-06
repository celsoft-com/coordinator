<script lang="ts">
	import Button from '#lib/service-dark/components/Button.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { repoHash, repoSettingsHash } from '#lib/view.ts';
	import { GitBranch, KeyRound, Pencil, Plus, Settings, SquareTerminal } from '@lucide/svelte';
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import Panel from './Panel.svelte';

	/** Every repo the bus keeps, by org: where it is checked out, its default branch, and what is working in it. */
	const page = usePage();
	const repos = $derived(page.st!.repos);
	const orgs = $derived([...new Set(repos.map((r) => r.repo.split('/')[0]))]);
	const loginOf = (org: string) => page.st!.logins.find((l) => l.orgs.some((o) => o.toLowerCase() === org.toLowerCase()));
	const icon = { class: 'sd-icon', size: 16, strokeWidth: 2 };
	const plural = (n: number, one: string) => one + (n === 1 ? '' : 's');
</script>

<div class="content-stack" data-view="repos">
	<div class="page-head">
		<div class="titles">
			<h1 class="title">Repos</h1>
			<p class="body-sm sub">Every repo the bus keeps, where it is checked out, and what is working in it.</p>
		</div>
		<Button variant="secondary" id="open-repo" onclick={() => page.open('repo')}><Plus class="sd-icon" size={16} strokeWidth={2} />Add repo</Button>
	</div>
	{#each orgs as org (org)}
		{@const l = loginOf(org)}
		<Panel title={org} data-org={org}>
			{#snippet actions()}
				<Button variant="secondary" size="sm" data-org-login={org} onclick={() => page.open('org-login', org)}>
					{#if l}<Pencil {...icon} />Change login{:else}<Plus {...icon} />Set login{/if}
				</Button>
			{/snippet}
			<div class="rows">
				<div class="row-item" data-org-account={org}>
					<div class="row-main">
						{#if l}
							<div class="row-line">
								<KeyRound {...icon} /><a class="mono" href="#settings">{l.login}</a>
								<span data-test="login-check">{#if !l.check}<Badge dot>Not checked</Badge>{:else}<Badge tone={l.check.ok ? 'success' : 'danger'} dot>{l.check.ok ? 'Checked' : 'Problem'}</Badge>{/if}</span>
								<span class="body-sm sub">{l.name} &lt;{l.email}&gt;</span>
							</div>
							{#if l.check && !l.check.ok}<div class="body-sm sub" data-test="login-problem">{l.check.text}</div>{/if}
						{:else}
							<div class="row-line"><KeyRound {...icon} /><span data-test="login-check"><Badge tone="warning" dot>No login</Badge></span></div>
							<div class="body-sm sub">Its repos get no commit identity or SSH key from the bus, and their work cannot land until one is set.</div>
						{/if}
					</div>
				</div>
				{#each repos.filter((r) => r.repo.split('/')[0] === org) as r (r.repo)}
					<div class="row-item" data-repo-row={r.repo}>
						<div class="row-main">
							<div class="row-line">
								<a class="mono" href={repoHash(r.repo)}>{r.repo}</a>
								<span data-test="default-branch"><Badge><GitBranch class="sd-icon" size={16} strokeWidth={2} />{r.default_branch}</Badge></span>
								<Button variant="quiet" size="sm" data-repo-terminal={r.repo} title="Open a terminal on its checkout in Herdr" aria-label="Open a terminal on {r.repo}" onclick={() => page.terminal(r.repo)}><SquareTerminal class="sd-icon" size={16} strokeWidth={2} /></Button>
								<Button variant="quiet" size="sm" data-repo-settings-link={r.repo} title="Open its settings" aria-label="Open the settings of {r.repo}" onclick={() => page.go(repoSettingsHash(r.repo))}><Settings class="sd-icon" size={16} strokeWidth={2} /></Button>
							</div>
							<div class="body-sm sub mono-sm">{r.path}</div>
						</div>
						<div class="counts body-sm" data-test="counts">
							<span><b>{r.live}</b> live</span><span><b>{r.slots}</b> {plural(r.slots, 'slot')}</span>
							<span><b>{r.open_issues}</b> open or held {plural(r.open_issues, 'issue')}</span>
						</div>
					</div>
				{/each}
			</div>
		</Panel>
	{:else}
		<p class="empty">No repos yet. Add one to start agents in it.</p>
	{/each}
</div>
