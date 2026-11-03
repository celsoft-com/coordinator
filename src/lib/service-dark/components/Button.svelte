<!-- Service Dark Button: primary, secondary, quiet or danger. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import Icon from './Icon.svelte';

  interface Props extends HTMLButtonAttributes {
    variant?: 'primary' | 'secondary' | 'quiet' | 'danger';
    size?: 'sm' | 'md';
    /** Lucide icon name shown before the label. */
    icon?: string;
    /** Full width of its container. */
    block?: boolean;
    children?: Snippet;
  }

  let {
    variant = 'secondary',
    size = 'md',
    icon,
    block = false,
    type = 'button',
    class: className,
    children,
    ...rest
  }: Props = $props();
</script>

<button
  {type}
  class={['sd-btn', `sd-btn-${variant}`, size === 'sm' && 'sd-btn-sm', block && 'sd-btn-block', className]}
  {...rest}
>
  {#if icon}<Icon name={icon} />{/if}
  {@render children?.()}
</button>
