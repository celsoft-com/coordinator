<script lang="ts">
	import Button from '#lib/service-dark/components/Button.svelte';
	import { usePage } from '#lib/page.svelte.ts';
	import MessageLine from './MessageLine.svelte';
	import Panel from './Panel.svelte';
	import { ASK_LABEL, askedPlan, sessionHash, when } from '#lib/view.ts';
	import { MessageSquareReply, Moon, PanelTop, Play } from '@lucide/svelte';

	/** The overview: Messages to you, then every Message on the bus, newest first. */
	const page = usePage();
	const inbox = $derived(page.st!.inbox.slice(-20).reverse());
	const log = $derived(page.st!.messages.slice(-100).reverse());
	const held = $derived(page.st!.throttle.held);
	/** Agents waiting on the user, oldest ask first, then those gone quiet. */
	const asking = $derived(Object.values(page.st!.sessions).filter((s) => s.ask).sort((a, b) => a.ask!.id - b.ask!.id));
	const quiet = $derived(Object.values(page.st!.sessions).filter((s) => !s.ask && s.quiet));

	/** Run held work now, whatever resources say. */
	async function startNow(id: number) {
		const out = await page.post('throttle-release', { id });
		page.note = out.error || '';
		await page.poll();
	}
</script>

<div class="content-stack">
	<div class="page-head">
		<div class="titles">
			<h1 class="title">Overview</h1>
			<p class="body-sm sub">Messages to you, then everything on the bus.</p>
		</div>
	</div>
	{#if held.length}
		<Panel title="Held work" sub="New work the throttle holds until resources recover, oldest first.">
			<div id="held" class="rows">
				{#each held as h (h.id)}
					<div class="row-item" data-held={h.id}>
						<div class="held-what body-sm">{h.what} <span class="sub">· from {h.sender}, {when(h.at)}</span></div>
						<Button variant="secondary" size="sm" data-start-now={h.id} onclick={() => startNow(h.id)}><Play class="sd-icon" size={16} strokeWidth={2} />Start now</Button>
					</div>
				{/each}
			</div>
		</Panel>
	{/if}
	{#if asking.length || quiet.length}
		<Panel title="Waiting on you" sub="Answer each in its own session, in its Herdr pane, or a plan here with Respond.">
			<div id="asks" class="rows">
				{#each asking as s (s.id)}
					{@const asked = askedPlan(page.st!.issues, s.ask)}
					<div class="row-item" data-ask={s.slot}>
						<div class="body-sm"><strong>{ASK_LABEL[s.ask!.kind]}</strong> · <a class="mono" href={sessionHash(s.id)}>{s.slot}</a> <span class="sub">· {when(s.ask!.at)}</span><div>{s.ask!.text}</div>{#if asked}<div><a href={asked.plan.link} target="_blank" rel="noopener" data-plan-link>{asked.plan.name}</a></div>{/if}</div>
						{#if asked}<Button variant="primary" size="sm" data-respond={s.id} onclick={() => page.open('respond', s.id)}><MessageSquareReply class="sd-icon" size={16} strokeWidth={2} />Respond</Button>{/if}
						{#if s.pane}<Button variant="secondary" size="sm" data-open-pane={s.id} onclick={() => page.focus(s.id)}><PanelTop class="sd-icon" size={16} strokeWidth={2} />Open its pane</Button>{/if}
					</div>
				{/each}
				{#each quiet as s (s.id)}
					<div class="row-item" data-quiet={s.slot}>
						<div class="body-sm"><Moon class="sd-icon" size={16} strokeWidth={2} /> <strong>Gone quiet</strong> · <a class="mono" href={sessionHash(s.id)}>{s.slot}</a><div class="sub">At rest since {when(s.idle_since)} with nothing asked.</div></div>
						{#if s.pane}<Button variant="secondary" size="sm" data-open-pane={s.id} onclick={() => page.focus(s.id)}><PanelTop class="sd-icon" size={16} strokeWidth={2} />Open its pane</Button>{/if}
					</div>
				{/each}
			</div>
		</Panel>
	{/if}
	<Panel title="For you">
		<div id="inbox" class="rows">
			{#each inbox as m (m.id)}<MessageLine {m} />{:else}<p class="empty">Nothing for you.</p>{/each}
		</div>
	</Panel>
	<Panel title="All messages">
		<div id="log" class="rows">
			{#each log as m (m.id)}<MessageLine {m} />{:else}<p class="empty">No messages yet.</p>{/each}
		</div>
	</Panel>
</div>
