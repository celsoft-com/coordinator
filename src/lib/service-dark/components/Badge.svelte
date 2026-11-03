<!-- Service Dark Badge: a short status or scope label. -->
<script lang="ts">
  import type { Snippet } from 'svelte';

  interface Props {
    tone?: 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'danger';
    /** A leading dot for live status. The text still carries the meaning. */
    dot?: boolean;
    children?: Snippet;
  }

  let { tone = 'neutral', dot = false, children }: Props = $props();
</script>

<span class={['sd-badge', tone !== 'neutral' && `sd-badge-${tone}`, dot && 'sd-badge-dot']}>{@render children?.()}</span>
