<!-- Service Dark IconButton: a square icon-only button with a required label. -->
<script lang="ts">
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import Icon from './Icon.svelte';

  interface Props extends HTMLButtonAttributes {
    /** Lucide icon name. */
    icon: string;
    /** Accessible name and tooltip. Required: the icon has no text. */
    label: string;
  }

  let { icon, label, type = 'button', class: className, ...rest }: Props = $props();
</script>

<button {type} class={['sd-iconbtn', className]} aria-label={label} title={label} {...rest}>
  <Icon name={icon} />
</button>
