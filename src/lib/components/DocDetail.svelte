<script lang="ts">
	import Badge from '#lib/service-dark/components/Badge.svelte';
	import Button from '#lib/service-dark/components/Button.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import { DOC_SANDBOX } from '#lib/schemas/doc.ts';
	import { ago, issueHash, STATE_BADGE, type DocView, type IssueView } from '#lib/view.ts';
	import { CircleCheck, ExternalLink } from '@lucide/svelte';
	import { onMount } from 'svelte';
	import Dialog from './Dialog.svelte';
	import SlotLink from './SlotLink.svelte';

	/** One of an issue's documents, framed whole under what the bus knows of it, live: its issue and how it stands, the slot that
	 * published it, and, when a plan links to it, whether the user approved it. Its own link shows the same, standalone. The frame is
	 * sandboxed, so its scripts never act as the user; through /docs/doc.js they read this context and ask to act, which the user
	 * confirms here first. */
	let { i, d, standalone = false }: { i: IssueView; d: DocView; standalone?: boolean } = $props();
	const page = usePage();
	const PROTOCOL = 'coordinator-doc/1';
	/** What a document may ask to send, each shown to the user first. */
	const ASKS = ['message', 'issue_comment', 'issue_plan'];

	const p = $derived(i.plans.find((p) => p.link === d.path));
	let picked = $state<number | null>(null);
	const shown = $derived(picked !== null && d.versions.includes(picked) ? picked : d.version);
	const src = $derived(d.frame.replace(/\/\d+\/index\.html$/, `/${shown}/index.html`));
	const approvedOther = $derived(!!p?.approved_at && p.approved_version !== null && p.approved_version !== d.version);

	let frame = $state<HTMLIFrameElement>();
	let watching = false;
	let asked = $state<{ id: number; type: string; body: Record<string, unknown> } | null>(null);
	let askOpen = $state(false);
	let askNote = $state('');

	const context = $derived.by(() => {
		const st = page.st!;
		const holder = i.holder ? st.sessions[st.slots[i.holder]] : undefined;
		return {
			document: { address: d.address, name: d.name, title: d.title, version: d.version, shown, versions: d.versions, by: d.by, updated_at: d.updated_at, link: d.link },
			repo: i.repo,
			issue: { address: i.address, title: i.title, type: i.type, state: i.state, holder: i.holder, plans: i.plans.map(({ name, link, approved_at, approved_version }) => ({ name, link, approved_at, approved_version })) },
			slot: holder ? { slot: i.holder, stage: holder.stage, status: holder.status, state: holder.state } : null,
			live: page.live
		};
	});

	const reply = (m: Record<string, unknown>) => frame?.contentWindow?.postMessage({ protocol: PROTOCOL, ...m }, '*');

	// A publish replaces the newest version in place, under the same link: setting that link again reloads the frame with the new files.
	let loaded = { src: '', at: '' };
	$effect(() => {
		const now = { src, at: d.updated_at };
		if (frame && now.src === loaded.src && now.at !== loaded.at && shown === d.version) {
			askOpen = false;
			frame.src = src;
		}
		loaded = now;
	});

	$effect(() => {
		const c = $state.snapshot(context);
		if (watching) reply({ op: 'change', context: c });
	});

	onMount(() => {
		const onMessage = (e: MessageEvent) => {
			if (!frame || e.source !== frame.contentWindow) return;
			const m = e.data;
			if (!m || m.protocol !== PROTOCOL) return;
			if (m.op === 'context') reply({ id: m.id, result: $state.snapshot(context) });
			else if (m.op === 'watch') {
				watching = true;
				reply({ op: 'change', context: $state.snapshot(context) });
			} else if (m.op === 'act') {
				const body = m.body && typeof m.body === 'object' ? m.body : {};
				if (!ASKS.includes(m.type)) reply({ id: m.id, error: `a document may ask to send only ${ASKS.join(', ')}` });
				else if (m.type !== 'message' && body.issue !== i.address) reply({ id: m.id, error: `a document acts only on its own issue, ${i.address}` });
				else if (asked) reply({ id: m.id, error: 'the user is still answering another request' });
				else {
					asked = { id: m.id, type: m.type, body };
					askNote = '';
					askOpen = true;
				}
			}
		};
		window.addEventListener('message', onMessage);
		return () => window.removeEventListener('message', onMessage);
	});

	// Closed without sending: the document hears the user declined.
	$effect(() => {
		if (!askOpen && asked) {
			reply({ id: asked.id, error: 'the user declined' });
			asked = null;
		}
	});

	async function send(): Promise<false | void> {
		const a = asked!;
		const out = await page.act({ type: a.type, body: a.body });
		if (out.error) {
			askNote = out.error;
			return false;
		}
		reply({ id: a.id, result: out });
		asked = null;
	}
</script>

<div class="content-stack doc-view" data-view="doc" data-doc={d.address}>
	<div class="page-head">
		<div class="titles">
			<div class="title-row">
				<h1 class="title">{d.title}</h1>
				<span data-test="doc-live"><Badge tone={page.live ? 'success' : 'warning'} dot>{page.live ? 'Live' : 'Offline'}</Badge></span>
			</div>
			<div class="row-line body-sm sub">
				<a class="mono-sm" href={issueHash(i.address)}>{i.address}</a>
				<Badge tone={STATE_BADGE[i.state].tone}>{STATE_BADGE[i.state].label}</Badge>
				<span>{i.title}</span>
			</div>
			<p class="body-sm sub" data-test="doc-meta">
				by <span class="mono-sm"><SlotLink slot={d.by} /></span>{' '}· <span class="mono-sm">{d.name}</span>{' '}· version {shown}{shown !== d.version ? ` of ${d.version}` : ''} · updated {ago(d.updated_at)}
			</p>
			{#if d.versions.length > 1}
				<div class="row-line body-sm sub" data-test="doc-versions">
					<span>Versions</span>
					{#each d.versions as v (v)}<Button variant={v === shown ? 'secondary' : 'quiet'} size="sm" data-doc-version={v} onclick={() => (picked = v)}>{v}</Button>{/each}
				</div>
			{/if}
		</div>
		<div class="actions">
			{#if p}
				<span data-test="doc-plan-state"
					><Badge tone={p.approved_at && !approvedOther ? 'success' : 'warning'}
						>{p.approved_at ? (approvedOther ? `Approved version ${p.approved_version}, now ${d.version}` : 'Plan approved') : 'Plan not approved yet'}</Badge
					></span
				>
				{#if (!p.approved_at || approvedOther) && i.state !== 'closed'}<Button variant="primary" data-approve-plan={p.link}
						onclick={() => page.act({ type: 'issue_plan', body: { issue: i.address, link: p.link, approved: true } })} icon={CircleCheck}>Approve plan</Button
					>{/if}
			{/if}
			{#if !standalone}<Button variant="secondary" data-doc-open={d.address} onclick={() => window.open(d.link, '_blank', 'noopener')} icon={ExternalLink}>Open in new tab</Button>{/if}
		</div>
	</div>
	<iframe bind:this={frame} class="doc-frame" title={d.title} {src} sandbox={DOC_SANDBOX}></iframe>
</div>
<Dialog id="doc-ask" form="doc-ask-form" title="This document asks to act as you" sub="It is sent only if you choose Send." icon="shield" action="Send" note={askNote} bind:open={askOpen} onsubmit={send}>
	{#if asked}
		<p class="body">{d.title} asks to send <span class="mono-sm" data-test="doc-ask-type">{asked.type}</span> as you:</p>
		<pre class="mono-sm doc-ask-body" data-test="doc-ask-body">{JSON.stringify(asked.body, null, 2)}</pre>
	{/if}
</Dialog>
